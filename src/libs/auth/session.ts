import { EnhancedDate } from '@kikiutils/shared/classes/enhanced-date';
import {
    cryptoSha256,
    timingSafeEqualStrings,
} from '@kikiutils/shared/crypto-hash';

import { redisClient } from '../../connections/redis';
import { AuthEventType } from '../../constants/auth';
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
    const authenticated = await authenticateAuthToken(realm, token);
    if (!authenticated) return;
    const { session } = authenticated;
    if (!authenticated.principalActiveMarked && !await ensureAuthPrincipalActive(realm, session.principalId)) return;
    if (session.restricted && hasAuthSecondFactor(realm, await findAuthPrincipalSetting(realm, session.principalId))) {
        await revokeAuthSession(realm, session.principalId, session.id);
        return;
    }

    return session;
}

/**
 * Compares the token's secret, generation and expiry. One Redis round trip reads the session, the generation counter
 * and the account-enabled marker (whether it was confirmed within the last 60 seconds).
 */
async function authenticateAuthToken(realm: Pick<AuthRealm, 'getConfig' | 'name'>, token: string) {
    const [
        principalId,
        sessionId,
        secret,
        ...rest
    ] = token.split('.');

    if (
        rest.length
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
        principalActiveMarked,
    ] = await Promise.all([
        redisClient.get(toSessionKey(realm, principalId, sessionId)),
        readAuthSessionGeneration(realm, principalId),
        redisClient.exists(toPrincipalActiveKey(realm, principalId)),
    ]);

    if (rawSession === null) return;
    const storedSession = JSON.parse(rawSession) as StoredAuthSession;
    if (!timingSafeEqualStrings(storedSession.secretHash, cryptoSha256(secret))) return;
    if (storedSession.generation !== generation) return;
    if (getSessionRemainingSeconds(storedSession, await realm.getConfig()) <= 0) return;
    return {
        principalActiveMarked,
        session: {
            ...storedSession,
            id: sessionId,
            principalId,
        },
    };
}

export async function createAuthSession(
    realm: Pick<AuthRealm, 'getConfig' | 'name' | 'onSessionsRevoked'>,
    input: CreateAuthSessionInput,
): Promise<CreatedAuthSession> {
    const config = await realm.getConfig();
    const now = EnhancedDate.now();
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

    const principalSessionsKey = toPrincipalSessionsKey(realm, input.principalId, input.generation);
    await Promise.all([
        redisClient.set(
            toSessionKey(realm, input.principalId, sessionId),
            JSON.stringify(storedSession),
            'EX',
            getSessionRemainingSeconds(storedSession, config, now).toString(),
        ),
        redisClient.sadd(principalSessionsKey, sessionId),
        redisClient.expire(principalSessionsKey, config.session.absoluteTimeoutSeconds),
    ]);

    // Tidy the index at login; when over the limit, kick the sessions ranked after the limit (least recently active).
    // Every concurrent login decides whom to kick by the same ordering, including itself: with concurrent logins only
    // the ones ranked first remain, rather than kicking each other so that all become invalid.
    const sessions = await listAuthSessions(realm, input.principalId);
    if (config.maxSessions !== null) {
        const excessSessions = sessions.slice(config.maxSessions);
        for (const session of excessSessions) await revokeAuthSession(realm, input.principalId, session.id);
        if (excessSessions.some((session) => session.id === sessionId)) throw new AuthError('sessionInvalid');
    }

    return {
        maxAgeSeconds: storedSession.restricted ? restrictedSessionTtlSeconds : config.session.absoluteTimeoutSeconds,
        session: {
            ...storedSession,
            id: sessionId,
            principalId: input.principalId,
        },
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
function getSessionRemainingSeconds(session: StoredAuthSession, config: PlatformAuthConfig, now = EnhancedDate.now()) {
    const createdAt = new EnhancedDate(session.createdAt);
    const expiresAt = session.restricted
        ? createdAt.addSeconds(restrictedSessionTtlSeconds)
        : EnhancedDate.min([
            createdAt.addSeconds(config.session.absoluteTimeoutSeconds),
            new EnhancedDate(session.lastActiveAt).addSeconds(config.session.idleTimeoutSeconds),
        ]);

    return expiresAt.differenceInSeconds(now, { roundingMethod: 'ceil' });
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
        else {
            sessions.push({
                ...storedSession,
                id: sessionId,
                principalId,
            });
        }
    });

    if (staleSessionIds.length) {
        await Promise.all([
            redisClient.srem(principalSessionsKey, ...staleSessionIds),
            redisClient.del(...staleSessionIds.map((sessionId) => toSessionKey(realm, principalId, sessionId))),
        ]);
    }

    return sessions.sort((a, b) => b.lastActiveAt - a.lastActiveAt || a.id.localeCompare(b.id));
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
    const generation = await redisClient.incr(toSessionGenerationKey(realm, principalId));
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
 * Kicks all sessions once before and once after a change that invalidates existing sessions (password change,
 * two-factor reset), and returns the result of the change.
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
) {
    await revokeAllAuthSessions(realm, principalId);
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
    const sessionIds = await redisClient.smembers(principalSessionsKey);
    if (!sessionIds.includes(session.id)) throw new AuthError('sessionInvalid');
    const otherSessionIds = sessionIds.filter((sessionId) => sessionId !== session.id);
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
 * Updated with write-if-exists, so a kicked session is not written back.
 */
export async function touchAuthSession(realm: Pick<AuthRealm, 'getConfig' | 'name'>, session: AuthSession) {
    if (session.restricted) return;
    const config = await realm.getConfig();
    const now = EnhancedDate.now();
    const thresholdSeconds = Math.min(
        300,
        Math.min(config.session.idleTimeoutSeconds, session.idleTimeoutSeconds) / 4,
    );

    if (new EnhancedDate(session.lastActiveAt).addSeconds(thresholdSeconds).isAfter(now)) return;
    const {
        id,
        principalId,
        ...storedSession
    } = session;

    storedSession.idleTimeoutSeconds = config.session.idleTimeoutSeconds;
    storedSession.lastActiveAt = now;
    const remainingSeconds = getSessionRemainingSeconds(storedSession, config, now);
    if (remainingSeconds <= 0) return;
    await redisClient.set(
        toSessionKey(realm, principalId, id),
        JSON.stringify(storedSession),
        'XX',
        'EX',
        remainingSeconds.toString(),
    );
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
