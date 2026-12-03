import { EnhancedDate } from '@kikiutils/shared/classes/enhanced-date';
import {
    cryptoSha256,
    timingSafeEqualStrings,
} from '@kikiutils/shared/crypto-hash';

import { redisClient } from '../../connections/redis';
import { AuthEventType } from '../../constants/auth';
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
    readAuthSessionGeneration,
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

async function assertQrCodeLoginEnabled(realm: Pick<AuthRealm, 'getConfig'>) {
    if (!(await realm.getConfig()).qrCodeLoginEnabled) throw new AuthError('qrCodeLoginDisabled');
}

/**
 * Creates a QR code login request on a device that is not logged in. `qrToken` goes in the QR URL; `pollSecret` stays
 * only on that device, so having only `qrToken` (e.g. from photographing the screen) cannot obtain a session.
 */
export async function createAuthQrCodeLogin(realm: Pick<AuthRealm, 'getConfig' | 'name'>, request: AuthRequestInfo) {
    await assertQrCodeLoginEnabled(realm);
    await consumeAuthAttempt(realm.name, 'unauthenticatedChallengeByIp', request.ip ?? '');
    const pollSecret = generateRandomToken();
    const qrToken = generateRandomToken();
    await redisClient.set(
        toRequestKey(realm, qrToken),
        JSON.stringify({
            createdAt: EnhancedDate.now(),
            ip: request.ip,
            pollSecretHash: cryptoSha256(pollSecret),
            userAgent: truncateAuthUserAgent(request.userAgent),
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
    await getQrCodeLoginRequest(realm, qrToken);
    const written = await redisClient.set(
        toDecisionKey(realm, qrToken),
        JSON.stringify({
            approved,
            factors: session.factors,
            principalId: session.principalId,
            sessionId: session.id,
        } satisfies QrCodeLoginDecision),
        'EX',
        qrCodeLoginTtlSeconds.toString(),
        'NX',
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
    const request = await getQrCodeLoginRequest(realm, qrToken);
    return {
        createdAt: new EnhancedDate(request.createdAt).toISOString(),
        ip: request.ip,
        userAgent: request.userAgent,
    };
}

async function getQrCodeLoginRequest(realm: Pick<AuthRealm, 'name'>, qrToken: string) {
    const rawRequest = await redisClient.get(toRequestKey(realm, qrToken));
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
    const qrCodeLoginRequest = await getQrCodeLoginRequest(realm, qrToken);
    if (!timingSafeEqualStrings(qrCodeLoginRequest.pollSecretHash, cryptoSha256(pollSecret))) {
        throw new AuthError('qrCodeLoginExpired');
    }

    const decisionKey = toDecisionKey(realm, qrToken);
    const rawPendingDecision = await redisClient.get(decisionKey);
    if (rawPendingDecision === null) return { state: 'pending' };
    // The generation must be read before the decision is taken.
    const { principalId } = JSON.parse(rawPendingDecision) as QrCodeLoginDecision;
    const generation = await readAuthSessionGeneration(realm, principalId);
    // Only one polling request can claim the decision.
    const rawDecision = await redisClient.getdel(decisionKey);
    if (rawDecision === null) throw new AuthError('qrCodeLoginExpired');
    await redisClient.del(toRequestKey(realm, qrToken));
    const decision = JSON.parse(rawDecision) as QrCodeLoginDecision;
    if (!decision.approved) return { state: 'rejected' };

    const approverSessions = await listAuthSessions(realm, decision.principalId);
    if (!approverSessions.some((session) => session.id === decision.sessionId && !session.restricted)) {
        throw new AuthError('qrCodeLoginExpired');
    }

    const principal = await realm.findPrincipalById(decision.principalId);
    if (!principal || !realm.isPrincipalActive(principal)) throw new AuthError('qrCodeLoginExpired');
    await assertAuthIpAccess(realm, request, decision.principalId);

    const created = await createAuthSession(
        realm,
        {
            approvedBySessionId: decision.sessionId,
            factors: decision.factors,
            generation,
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

function toDecisionKey(realm: Pick<AuthRealm, 'name'>, qrToken: string) {
    return authRedisKey(realm.name, 'qr-code-login-decision', cryptoSha256(qrToken));
}

function toRequestKey(realm: Pick<AuthRealm, 'name'>, qrToken: string) {
    return authRedisKey(realm.name, 'qr-code-login', cryptoSha256(qrToken));
}
