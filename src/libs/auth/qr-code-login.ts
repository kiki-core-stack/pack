import { EnhancedDate } from '@kikiutils/shared/classes/enhanced-date';
import {
    cryptoSha256,
    timingSafeEqualStrings,
} from '@kikiutils/shared/crypto-hash';
import { createRedisScriptRunner } from '@kikiutils/shared/redis/script-runner';

import { redisClient } from '../../connections/redis';
import { AuthEventType } from '../../constants/auth';
import * as redisScripts from '../../redis-scripts';
import type { AuthFactor } from '../../types/auth';

import { generateRandomToken } from './_internals/crypto';
import { authRedisKey } from './_internals/redis';
import { assertAuthIpAccess } from './access';
import { AuthError } from './errors/auth-error';
import {
    recordAuthEvent,
    truncateAuthUserAgent,
} from './event';
import { consumeAuthAttempt } from './rate-limit';
import type { AuthRealm } from './realm';
import {
    createAuthSession,
    listAuthSessions,
} from './session';
import type { CreatedAuthSession } from './session';
import type {
    AuthPrincipal,
    AuthRequestInfo,
    AuthSession,
} from './types';

export type AuthQrCodeLoginPollOutcome =
  | {
      created: CreatedAuthSession;
      state: 'completed';
  }
  | { state: 'pending' | 'rejected' };

interface QrCodeLoginDecision {
    approved: boolean;
    factors: AuthFactor[];
    principalId: string;
    sessionId: string;
}

interface QrCodeLoginRequest {
    createdAt: number;
    ip?: string;
    pollSecretHash: string;
    userAgent?: string;
}

const qrCodeLoginTtlSeconds = 120;
const decideOrClaim = createRedisScriptRunner<null | string>(redisClient, redisScripts.auth.qrCodeLogin);

async function assertQrCodeLoginEnabled(realm: Pick<AuthRealm, 'getConfig'>) {
    if (!(await realm.getConfig()).qrCodeLoginEnabled) throw new AuthError('qrCodeLoginDisabled');
}

/**
 * Creates a QR code login request on a device that is not logged in. `qrToken` goes in the QR URL's fragment, keeping
 * it out of access logs; `pollSecret` stays only on that device, so having only `qrToken` (e.g. from photographing the
 * screen) cannot obtain a session.
 */
export async function createAuthQrCodeLogin(realm: Pick<AuthRealm, 'getConfig' | 'name'>, request: AuthRequestInfo) {
    await assertQrCodeLoginEnabled(realm);
    await consumeAuthAttempt(realm.name, 'unauthenticatedChallengeByIp', request.ip ?? '');
    const pollSecret = generateRandomToken();
    const qrToken = generateRandomToken();
    const userAgent = truncateAuthUserAgent(request.userAgent);
    await redisClient.set(
        qrCodeLoginKeys(realm, qrToken)[0],
        JSON.stringify({
            createdAt: EnhancedDate.now(),
            ...request.ip === undefined ? {} : { ip: request.ip },
            pollSecretHash: cryptoSha256(pollSecret),
            ...userAgent === undefined ? {} : { userAgent },
        } satisfies QrCodeLoginRequest),
        'EX',
        qrCodeLoginTtlSeconds.toString(),
    );

    return {
        expiresInSeconds: qrCodeLoginTtlSeconds,
        pollSecret,
        qrToken,
    };
}

/**
 * A logged-in device approves or rejects a QR code login. Writing only if absent ensures only the first decision takes
 * effect; restricted sessions cannot approve.
 */
export async function decideAuthQrCodeLogin(
    realm: Pick<AuthRealm, 'getConfig' | 'name' | 'onEvent'>,
    session: AuthSession,
    qrToken: string,
    approved: boolean,
    request: AuthRequestInfo,
) {
    await assertQrCodeLoginEnabled(realm);
    if (session.restricted) throw new AuthError('secondFactorSetupRequired');
    const written = await decideOrClaim(
        qrCodeLoginKeys(realm, qrToken),
        [
            JSON.stringify({
                approved,
                factors: session.factors,
                principalId: session.principalId,
                sessionId: session.id,
            } satisfies QrCodeLoginDecision),
            qrCodeLoginTtlSeconds,
        ],
    );

    if (written === null) throw new AuthError('qrCodeLoginExpired');
    await recordAuthEvent(
        realm,
        {
            principalId: session.principalId,
            request,
            sessionId: session.id,
            type: approved ? AuthEventType.QrCodeLoginApproved : AuthEventType.QrCodeLoginRejected,
        },
    );
}

/**
 * Queries the requester's information after a logged-in device scans, for display on the confirmation screen.
 */
export async function getAuthQrCodeLoginInfo(realm: Pick<AuthRealm, 'getConfig' | 'name'>, qrToken: string) {
    await assertQrCodeLoginEnabled(realm);
    const request = parseQrCodeLoginRequest(await redisClient.get(qrCodeLoginKeys(realm, qrToken)[0]));
    return {
        createdAt: new EnhancedDate(request.createdAt).toISOString(),
        ip: request.ip,
        userAgent: request.userAgent,
    };
}

function parseQrCodeLoginRequest(rawRequest: null | string) {
    if (rawRequest === null) throw new AuthError('qrCodeLoginExpired');
    return JSON.parse(rawRequest) as QrCodeLoginRequest;
}

/**
 * The device that is not logged in polls for the result. After approval it claims the decision and a new session is
 * issued on that device; the new session inherits the approver's login factors and records the approval source.
 */
export async function pollAuthQrCodeLogin<P extends AuthPrincipal>(
    realm: AuthRealm<P>,
    qrToken: string,
    pollSecret: string,
    request: AuthRequestInfo,
): Promise<AuthQrCodeLoginPollOutcome> {
    await assertQrCodeLoginEnabled(realm);
    const keys = qrCodeLoginKeys(realm, qrToken);
    const [rawRequest, decisionSnapshot] = await redisClient.mget(...keys) as [null | string, null | string];
    const qrCodeLoginRequest = parseQrCodeLoginRequest(rawRequest);
    if (!timingSafeEqualStrings(qrCodeLoginRequest.pollSecretHash, cryptoSha256(pollSecret))) {
        throw new AuthError('qrCodeLoginExpired');
    }

    if (decisionSnapshot === null) return { state: 'pending' };
    const rawDecision = await decideOrClaim(keys, []);
    if (rawDecision === null) throw new AuthError('qrCodeLoginExpired');
    if (rawDecision === '') return { state: 'pending' };
    const decision = JSON.parse(rawDecision) as QrCodeLoginDecision;
    if (!decision.approved) return { state: 'rejected' };

    const sessions = await listAuthSessions(realm, decision.principalId);
    const approver = sessions.find((session) => session.id === decision.sessionId);
    if (!approver || approver.restricted) throw new AuthError('qrCodeLoginExpired');

    if (!await realm.findActivePrincipalById(decision.principalId)) throw new AuthError('qrCodeLoginExpired');
    await assertAuthIpAccess(realm, request, decision.principalId);

    const created = await createAuthSession(
        realm,
        {
            approvedBySessionId: decision.sessionId,
            factors: decision.factors,
            generation: approver.generation,
            principalId: decision.principalId,
            request,
        },
    );

    await recordAuthEvent(
        realm,
        {
            metadata: { approvedBySessionId: decision.sessionId },
            principalId: decision.principalId,
            request,
            sessionId: created.session.id,
            type: AuthEventType.LoginSuccess,
        },
    );

    return {
        created,
        state: 'completed',
    };
}

function qrCodeLoginKeys(realm: Pick<AuthRealm, 'name'>, qrToken: string) {
    const hash = cryptoSha256(qrToken);
    return [
        authRedisKey(realm.name, 'qr-code-login', hash),
        authRedisKey(realm.name, 'qr-code-login-decision', hash),
    ] as const;
}
