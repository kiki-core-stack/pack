import {
    cryptoSha256,
    timingSafeEqualStrings,
} from '@kikiutils/shared/crypto-hash';
import { createRedisScriptRunner } from '@kikiutils/shared/redis/script-runner';

import { redisClient } from '../../connections/redis';
import { AuthEventType } from '../../constants/auth';
import * as redisScripts from '../../redis-scripts';
import type { AuthFactor } from '../../types/auth';
import type { PlatformAuthConfig } from '../../types/platform';
import { logger } from '../_internals/logger';

import { generateRandomToken } from './_internals/crypto';
import { authRedisKey } from './_internals/redis';
import { AuthError } from './errors/auth-error';
import {
    recordAuthEvent,
    truncateAuthUserAgent,
} from './event';
import {
    findAuthPrincipalSetting,
    hasAuthSecondFactor,
} from './principal-setting';
import type { AuthRealm } from './realm';
import type {
    AuthRequestInfo,
    AuthSession,
    StoredAuthSession,
} from './types';

/**
 * Realm members session verification uses; none depend on the principal type, so a union of realms is accepted.
 */
export type AuthSessionRealm = Pick<AuthRealm, 'findActivePrincipalById' | 'getConfig' | 'name' | 'onSessionsRevoked' | 'webauthn'>;

export interface CreateAuthSessionInput {
    approvedBySessionId?: string;
    factors: AuthFactor[];

    /**
     * Must be read with `readAuthSessionGeneration` before any factor is verified: if a kick-all occurs during
     * verification (e.g. a concurrent password change), the session created with the old generation is invalid.
     */
    generation: number;
    principalId: string;
    request: AuthRequestInfo;
    restricted?: boolean;
}

export interface CreatedAuthSession {
    /**
     * Seconds the cookie is valid: the time remaining until the absolute limit.
     */
    maxAgeSeconds: number;
    session: AuthSession;
    token: string;
}

const advanceGeneration = createRedisScriptRunner<number>(redisClient, redisScripts.auth.advanceSessionGeneration);
const writeSession = createRedisScriptRunner<number | string>(redisClient, redisScripts.auth.writeSession);
const principalActiveMarkTtlSeconds = 60;
const principalIdPattern = /^[\da-f]{24}$/;
const restrictedSessionTtlSeconds = 900;
const tokenPartPattern = /^[\w-]{16,64}$/;

/**
 * Verifies a session by token, shared by HTTP requests and long-lived connections (e.g. ws.io). Checks in order:
 * - Secret, generation and expiry.
 * - The account still exists and is enabled (re-queried about every 60 seconds; if not, kicks all of the account's
 *   sessions).
 * - A restricted session is still needed: kicked once the account has a second factor (set up by another session); the
 *   holder must log in again and pass the second step.
 *
 * Does not check the IP access policy, does not extend the session, and does not distinguish restricted sessions; the
 * caller handles these according to use.
 */
export async function authenticateAuthSession(realm: AuthSessionRealm, token: string): Promise<AuthSession | undefined> {
    const [
        principalId,
        sessionId,
        secret,
        extra,
    ] = token.split('.', 4);

    if (
        extra !== undefined
        || !principalId
        || !sessionId
        || !secret
        // The token comes from the client; its format must be validated before composing a Redis key.
        || !principalIdPattern.test(principalId)
        || !tokenPartPattern.test(sessionId)
        || !tokenPartPattern.test(secret)
    ) return;

    const [
        rawSession,
        generation,
        principalActive,
    ] = await Promise.all([
        redisClient.get(toSessionKey(realm, principalId, sessionId)),
        readAuthSessionGeneration(realm, principalId),
        redisClient.exists(toPrincipalActiveKey(realm, principalId)),
    ]);

    if (!rawSession) return;
    const stored = JSON.parse(rawSession) as StoredAuthSession;
    if (stored.generation !== generation || !timingSafeEqualStrings(stored.secretHash, cryptoSha256(secret))) return;
    if (getSessionRemainingSeconds(stored, await realm.getConfig()) <= 0) return;
    if (!principalActive && !await ensureAuthPrincipalActive(realm, principalId)) return;
    if (stored.restricted && hasAuthSecondFactor(realm, await findAuthPrincipalSetting(realm, principalId))) {
        await revokeAuthSession(realm, principalId, sessionId);
        return;
    }

    return toAuthSession(stored, sessionId, principalId);
}

export async function createAuthSession(
    realm: Pick<AuthRealm, 'getConfig' | 'name' | 'onSessionsRevoked'>,
    input: CreateAuthSessionInput,
): Promise<CreatedAuthSession> {
    const config = await realm.getConfig();
    const now = Date.now();
    const secret = generateRandomToken();
    const sessionId = generateRandomToken(16);
    const storedSession: StoredAuthSession = {
        approvedBySessionId: input.approvedBySessionId,
        createdAt: now,
        factors: input.factors,
        generation: input.generation,
        idleTimeoutSeconds: config.session.idleTimeoutSeconds,
        ip: input.request.ip,
        lastActiveAt: now,
        restricted: input.restricted ?? false,
        secretHash: cryptoSha256(secret),
        userAgent: truncateAuthUserAgent(input.request.userAgent),
    };

    const maxAgeSeconds = storedSession.restricted ? restrictedSessionTtlSeconds : config.session.absoluteTimeoutSeconds;
    const keys = [
        toSessionKey(realm, input.principalId, sessionId),
        toPrincipalSessionsKey(realm, input.principalId, input.generation),
        toSessionGenerationKey(realm, input.principalId),
    ];

    if (input.approvedBySessionId !== undefined) keys.push(toSessionKey(realm, input.principalId, input.approvedBySessionId));
    const written = await writeSession(
        keys,
        [
            sessionId,
            JSON.stringify(storedSession),
            getSessionRemainingSeconds(storedSession, config, now),
            maxAgeSeconds,
            input.generation,
        ],
    );

    if (written === -1) throw new AuthError('qrCodeLoginExpired');
    if (!written) throw new AuthError('sessionInvalid');

    // Tidy the index at login; when over the limit, kick the sessions ranked after the limit (least recently active).
    // Every concurrent login decides whom to kick by the same ordering, including itself: with concurrent logins only
    // the ones ranked first remain, rather than kicking each other so that all become invalid.
    const sessions = await listGenerationSessions(realm, input.principalId, input.generation, config);
    const limit = config.maxSessions;
    if (limit !== null && sessions.length > limit) {
        const excess = sortSessions(sessions).slice(limit);
        for (const session of excess) await revokeAuthSession(realm, input.principalId, session.id);
        if (excess.some((session) => session.id === sessionId)) throw new AuthError('sessionInvalid');
    }

    return {
        maxAgeSeconds,
        session: toAuthSession(storedSession, sessionId, input.principalId),
        token: `${input.principalId}.${sessionId}.${secret}`,
    };
}

/**
 * Queries the database to confirm the account exists and is enabled: if so, writes a 60-second marker (shared by all
 * workers and machines); if not, kicks everything and returns false.
 */
async function ensureAuthPrincipalActive(realm: Pick<AuthRealm, 'findActivePrincipalById' | 'name' | 'onSessionsRevoked'>, principalId: string) {
    if (!await realm.findActivePrincipalById(principalId)) {
        await revokeAllAuthSessions(realm, principalId);
        return false;
    }

    await redisClient.set(toPrincipalActiveKey(realm, principalId), '1', 'EX', principalActiveMarkTtlSeconds.toString());
    return true;
}

/**
 * Seconds a session can still live under the current settings; 0 or less means expired.
 */
function getSessionRemainingSeconds(session: StoredAuthSession, config: PlatformAuthConfig, now = Date.now()) {
    const expiresAt = session.restricted
        ? session.createdAt + restrictedSessionTtlSeconds * 1000
        : Math.min(
            session.createdAt + config.session.absoluteTimeoutSeconds * 1000,
            session.lastActiveAt + config.session.idleTimeoutSeconds * 1000,
        );

    return Math.ceil((expiresAt - now) / 1000);
}

/**
 * Lists the account's valid sessions in the current generation (most recently active first, ties by ID so the order is
 * stable), and removes stale members from the index.
 */
export async function listAuthSessions(realm: Pick<AuthRealm, 'getConfig' | 'name'>, principalId: string): Promise<AuthSession[]> {
    const [config, generation] = await Promise.all([
        realm.getConfig(),
        readAuthSessionGeneration(realm, principalId),
    ]);

    return sortSessions(await listGenerationSessions(realm, principalId, generation, config));
}

async function listGenerationSessions(realm: Pick<AuthRealm, 'name'>, principalId: string, generation: number, config: PlatformAuthConfig) {
    const principalSessionsKey = toPrincipalSessionsKey(realm, principalId, generation);
    const sessionIds = await redisClient.smembers(principalSessionsKey);
    if (!sessionIds.length) return [];
    const rawSessions = await redisClient.mget(
        ...sessionIds.map((sessionId) => toSessionKey(realm, principalId, sessionId)),
    );

    const sessions: AuthSession[] = [];
    const staleSessionIds: string[] = [];
    sessionIds.forEach((sessionId, index) => {
        const rawSession = rawSessions[index];
        const storedSession = rawSession ? JSON.parse(rawSession) as StoredAuthSession : undefined;
        if (!storedSession || getSessionRemainingSeconds(storedSession, config) <= 0) staleSessionIds.push(sessionId);
        else sessions.push(toAuthSession(storedSession, sessionId, principalId));
    });

    if (staleSessionIds.length) {
        await Promise.all([
            redisClient.srem(principalSessionsKey, ...staleSessionIds),
            redisClient.del(...staleSessionIds.map((sessionId) => toSessionKey(realm, principalId, sessionId))),
        ]);
    }

    return sessions;
}

async function notifySessionsRevoked(realm: Pick<AuthRealm, 'name' | 'onSessionsRevoked'>, principalId: string, sessionIds: string[]) {
    if (!sessionIds.length) return;
    try {
        await realm.onSessionsRevoked?.(principalId, sessionIds);
    } catch (error) {
        logger.error(
            'Auth realm onSessionsRevoked failed',
            {
                error,
                realm: realm.name,
            },
        );
    }
}

export async function readAuthSessionGeneration(realm: Pick<AuthRealm, 'name'>, principalId: string) {
    return Number(await redisClient.get(toSessionGenerationKey(realm, principalId))) || 0;
}

/**
 * Kicks all of the account's sessions: increments the generation counter (a single atomic command), after which
 * sessions with a mismatched generation are all invalid, so sessions being created concurrently are not missed; then
 * clears the previous generation's sessions and index. Returns the IDs of the kicked sessions.
 */
export async function revokeAllAuthSessions(realm: Pick<AuthRealm, 'name' | 'onSessionsRevoked'>, principalId: string) {
    return await revokeAuthSessionGeneration(realm, principalId);
}

/**
 * Kicks all sessions once before and once after a change that invalidates existing sessions (password change,
 * two-factor reset), and returns the result of the change. With `expectedGeneration`, the first kick only happens while
 * the generation is still that value, otherwise `challengeExpired` is thrown and the change does not run.
 *
 * The change and the kick belong to the database and Redis respectively and cannot be committed together:
 * - Kick first: if the kick fails the change does not happen, so there is no state of "changed but existing sessions
 *   still valid".
 * - Kick again after the change: clears sessions that logged in with the old credentials between the two kicks; runs
 *   even if the change fails.
 */
export async function revokeAllAuthSessionsAround<T>(
    realm: Pick<AuthRealm, 'name' | 'onSessionsRevoked'>,
    principalId: string,
    change: () => Promise<T>,
    expectedGeneration?: number,
) {
    await revokeAuthSessionGeneration(realm, principalId, expectedGeneration);
    try {
        return await change();
    } finally {
        await revokeAllAuthSessions(realm, principalId);
    }
}

/**
 * Kicks a single session; returns whether one was actually deleted.
 *
 * Deletes, notifies, and cleans the index in that order: IDs left in the index are cleared on listing and should not
 * block notification.
 */
export async function revokeAuthSession(realm: Pick<AuthRealm, 'name' | 'onSessionsRevoked'>, principalId: string, sessionId: string) {
    if (!principalIdPattern.test(principalId) || !tokenPartPattern.test(sessionId)) return false;
    const generation = await readAuthSessionGeneration(realm, principalId);
    const deletedCount = await redisClient.del(toSessionKey(realm, principalId, sessionId));
    if (deletedCount === 1) await notifySessionsRevoked(realm, principalId, [sessionId]);
    await redisClient.srem(toPrincipalSessionsKey(realm, principalId, generation), sessionId);
    return deletedCount === 1;
}

async function revokeAuthSessionGeneration(
    realm: Pick<AuthRealm, 'name' | 'onSessionsRevoked'>,
    principalId: string,
    expectedGeneration?: number,
) {
    const key = toSessionGenerationKey(realm, principalId);
    const generation = expectedGeneration === undefined
        ? await redisClient.incr(key)
        : await advanceGeneration([key], [expectedGeneration]);

    if (generation === 0) throw new AuthError('challengeExpired');
    const previousPrincipalSessionsKey = toPrincipalSessionsKey(realm, principalId, generation - 1);
    const sessionIds = await redisClient.smembers(previousPrincipalSessionsKey);
    await redisClient.del(
        previousPrincipalSessionsKey,
        ...sessionIds.map((sessionId) => toSessionKey(realm, principalId, sessionId)),
    );

    await notifySessionsRevoked(realm, principalId, sessionIds);
    return sessionIds;
}

/**
 * Kicks all other sessions (kick other devices): the current session is left untouched, with no generation bump or
 * reissue, so long-lived connections bound to it are unaffected.
 *
 * Targets come from the index of "the generation the current session belongs to", not the latest generation: when that
 * generation has been kicked entirely the index no longer exists, the current session is not in it, so `sessionInvalid`
 * is thrown and sessions of later generations are not touched.
 * Sessions created after the index was read are not targets. Notification covers the kicked targets, which may include
 * ones already expired or deleted by another request; the event's `count` is the number actually deleted.
 */
export async function revokeOtherAuthSessions(realm: Pick<AuthRealm, 'name' | 'onEvent' | 'onSessionsRevoked'>, session: AuthSession, request: AuthRequestInfo) {
    const principalSessionsKey = toPrincipalSessionsKey(realm, session.principalId, session.generation);
    const otherSessionIds = await redisClient.smembers(principalSessionsKey);
    const currentIndex = otherSessionIds.indexOf(session.id);
    if (currentIndex === -1) throw new AuthError('sessionInvalid');
    otherSessionIds.splice(currentIndex, 1);
    let count = 0;
    if (otherSessionIds.length) {
        count = await redisClient.del(
            ...otherSessionIds.map((sessionId) => toSessionKey(realm, session.principalId, sessionId)),
        );

        await notifySessionsRevoked(realm, session.principalId, otherSessionIds);
        await redisClient.srem(principalSessionsKey, ...otherSessionIds);
    }

    await recordAuthEvent(
        realm,
        {
            metadata: { count },
            principalId: session.principalId,
            request,
            sessionId: session.id,
            type: AuthEventType.OtherSessionsRevoked,
        },
    );
}

function sortSessions(sessions: AuthSession[]) {
    return sessions.sort((a, b) => b.lastActiveAt - a.lastActiveAt || a.id.localeCompare(b.id));
}

function toAuthSession(stored: StoredAuthSession, id: string, principalId: string): AuthSession {
    return {
        ...stored,
        id,
        principalId,
    };
}

function toPrincipalActiveKey(realm: Pick<AuthRealm, 'name'>, principalId: string) {
    return authRedisKey(realm.name, 'principal-active', principalId);
}

function toPrincipalSessionsKey(realm: Pick<AuthRealm, 'name'>, principalId: string, generation: number) {
    return authRedisKey(realm.name, 'principal-sessions', principalId, generation);
}

function toSessionGenerationKey(realm: Pick<AuthRealm, 'name'>, principalId: string) {
    return authRedisKey(realm.name, 'session-generation', principalId);
}

function toSessionKey(realm: Pick<AuthRealm, 'name'>, principalId: string, sessionId: string) {
    return authRedisKey(realm.name, 'session', principalId, sessionId);
}

/**
 * Writes back the last activity time and TTL only when more than the threshold has passed since the last extension.
 * The idle timeout is the smaller of the current setting and the value used at the last write, so existing sessions are
 * still extended within their original lifetime after the setting is raised.
 * The write requires the same generation and last activity time, so a stale request cannot undo a kick or a newer touch.
 */
export async function touchAuthSession(realm: Pick<AuthRealm, 'getConfig' | 'name'>, session: AuthSession) {
    if (session.restricted) return;
    const config = await realm.getConfig();
    const now = Date.now();
    const thresholdSeconds = Math.min(
        300,
        Math.min(config.session.idleTimeoutSeconds, session.idleTimeoutSeconds) / 4,
    );

    if (session.lastActiveAt + thresholdSeconds * 1000 > now || getSessionRemainingSeconds(session, config, now) <= 0) return;
    const {
        id,
        principalId,
        ...storedSession
    } = session;

    const expected = JSON.stringify(storedSession);
    storedSession.idleTimeoutSeconds = config.session.idleTimeoutSeconds;
    storedSession.lastActiveAt = now;
    const remainingSeconds = getSessionRemainingSeconds(storedSession, config, now);
    const writeIfCurrent = async (previous: string) => await writeSession(
        [
            toSessionKey(realm, principalId, id),
            toPrincipalSessionsKey(realm, principalId, session.generation),
            toSessionGenerationKey(realm, principalId),
        ],
        [
            id,
            JSON.stringify(storedSession),
            remainingSeconds,
            remainingSeconds,
            session.generation,
            previous,
        ],
    );

    const current = await writeIfCurrent(expected);
    // Callers can supply an equivalent session with a different property order. Retry against its stored bytes
    // only if the last activity time still matches.
    if (typeof current === 'string' && (JSON.parse(current) as StoredAuthSession).lastActiveAt === session.lastActiveAt) {
        await writeIfCurrent(current);
    }
}

/**
 * After a restricted session binds a second factor, reissues a normal session. Successfully deleting the restricted
 * session is the condition for allowing it; throws `sessionInvalid` if it was already kicked. The new session keeps the
 * restricted session's generation, so a kick-all in the meantime invalidates the new session.
 */
export async function upgradeRestrictedAuthSession(
    realm: Pick<AuthRealm, 'getConfig' | 'name' | 'onSessionsRevoked'>,
    session: AuthSession,
    factor: AuthFactor,
    request: AuthRequestInfo,
) {
    if (!await revokeAuthSession(realm, session.principalId, session.id)) throw new AuthError('sessionInvalid');
    return await createAuthSession(
        realm,
        {
            factors: [
                ...session.factors,
                factor,
            ],
            generation: session.generation,
            principalId: session.principalId,
            request,
        },
    );
}
