import { cryptoSha256 } from '@kikiutils/shared/crypto-hash';
import { createRedisScriptRunner } from '@kikiutils/shared/redis/script-runner';

import { redisClient } from '../../connections/redis';
import { AuthEventType } from '../../constants/auth';
import * as redisScripts from '../../redis-scripts';
import type { AuthFactor } from '../../types/auth';

import { authRedisKey } from './_internals/redis';
import { AuthRateLimitError } from './errors/rate-limit-error';
import { recordAuthEvent } from './event';
import type { AuthRealm } from './realm';
import type { AuthRequestInfo } from './types';

const countAttempt = createRedisScriptRunner<number>(redisClient, redisScripts.auth.countAttempt);

type AuthAttemptKind = keyof typeof authRateLimits;

const standardLimit = {
    limit: 5,
    windowSeconds: 900,
};

// Accepted trade-off: anyone can lock an account's password login for up to one window via the per-identifier limit;
// passkey login is unaffected.
const authRateLimits = {
    codeBySubject: standardLimit,
    codeSendBySubject: standardLimit,
    currentPasswordByPrincipal: standardLimit,
    passwordByIdentifier: {
        limit: 20,
        windowSeconds: 900,
    },
    passwordByIdentifierAndIp: standardLimit,
    passwordResetSendByPrincipal: standardLimit,
    secondFactorByPrincipal: standardLimit,
    totpSetupByPrincipal: standardLimit,
    unauthenticatedChallengeByIp: {
        limit: 30,
        windowSeconds: 60,
    },
} as const;

function assertWithinLimit(count: number, limit: number) {
    if (count > limit) throw new AuthRateLimitError(count === limit + 1);
}

export async function clearAuthAttempts(realmName: string, kind: AuthAttemptKind, key: string) {
    await redisClient.del(toAttemptsKey(realmName, kind, key));
}

/**
 * Count first, then verify: once this throws `AuthRateLimitError` the caller must not verify; the count is cleared only
 * after successful verification. Must not be changed to "read the count, increment only on failure", otherwise a large
 * number of concurrent guesses would all pass the attempt check.
 */
export async function consumeAuthAttempt(realmName: string, kind: AuthAttemptKind, key: string) {
    const { limit, windowSeconds } = authRateLimits[kind];
    const count = await countAttempt([toAttemptsKey(realmName, kind, key)], [windowSeconds]);
    assertWithinLimit(count, limit);
}

export async function consumeAuthCodeAttempt(realmName: string, subject: string, codeKey: string, hash: string) {
    const { limit, windowSeconds } = authRateLimits.codeBySubject;
    const count = await countAttempt(
        [
            toAttemptsKey(realmName, 'codeBySubject', subject),
            codeKey,
        ],
        [
            windowSeconds,
            limit,
            hash,
        ],
    );

    assertWithinLimit(count, limit);
    return count === 0;
}

/**
 * `consumeAuthAttempt` keyed by account; writes one `RateLimited` event the first time the threshold is exceeded.
 */
export async function consumeAuthPrincipalAttempt(
    realm: Pick<AuthRealm, 'name' | 'onEvent'>,
    kind: AuthAttemptKind,
    principalId: string,
    factor: AuthFactor,
    request?: AuthRequestInfo,
) {
    await recordAuthRateLimitAround(
        realm,
        principalId,
        factor,
        request,
        async () => await consumeAuthAttempt(realm.name, kind, principalId),
    );
}

/**
 * Runs the counted verification `verify`; writes one `RateLimited` event the first time it exceeds the threshold.
 */
export async function recordAuthRateLimitAround<T>(
    realm: Pick<AuthRealm, 'name' | 'onEvent'>,
    principalId: string,
    factor: AuthFactor,
    request: AuthRequestInfo | undefined,
    verify: () => Promise<T>,
) {
    try {
        return await verify();
    } catch (error) {
        if (error instanceof AuthRateLimitError && error.first) {
            await recordAuthEvent(
                realm,
                {
                    factor,
                    principalId,
                    ...request ? { request } : {},
                    type: AuthEventType.RateLimited,
                },
            );
        }

        throw error;
    }
}

// The key may contain client-supplied strings; hash it before using it as the Redis key to keep a fixed length.
function toAttemptsKey(realmName: string, kind: string, key: string) {
    return authRedisKey(realmName, 'attempts', kind, cryptoSha256(key));
}
