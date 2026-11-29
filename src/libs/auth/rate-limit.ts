import { cryptoSha256 } from '@kikiutils/shared/crypto-hash';

import { redisClient } from '../../connections/redis';
import { AuthEventType } from '../../constants/auth';
import type { AuthFactor } from '../../types/auth';

import { authRedisKey } from './_internals/redis';
import { AuthError } from './error';
import { recordAuthEvent } from './event';
import type { AuthRealm } from './realm';
import type { AuthRequestInfo } from './types';

type AuthAttemptKind = keyof typeof authRateLimits;

const authRateLimits = {
    codeBySubject: {
        limit: 5,
        windowSeconds: 900,
    },
    codeSendBySubject: {
        limit: 5,
        windowSeconds: 900,
    },
    currentPasswordByPrincipal: {
        limit: 5,
        windowSeconds: 900,
    },
    passwordByIdentifier: {
        limit: 20,
        windowSeconds: 900,
    },
    passwordByIdentifierAndIp: {
        limit: 5,
        windowSeconds: 900,
    },
    passwordResetSendByPrincipal: {
        limit: 5,
        windowSeconds: 900,
    },
    secondFactorByPrincipal: {
        limit: 5,
        windowSeconds: 900,
    },
    totpSetupByPrincipal: {
        limit: 5,
        windowSeconds: 900,
    },
    unauthenticatedChallengeByIp: {
        limit: 30,
        windowSeconds: 60,
    },
} as const satisfies Record<string, { limit: number; windowSeconds: number }>;

export class AuthRateLimitError extends AuthError {
    /**
     * Whether this is the first time the threshold is exceeded within this counting period; the event is recorded only
     * this once, and later blocked requests are not written.
     */
    readonly first: boolean;

    constructor(first: boolean) {
        super('tooManyAttempts');
        this.first = first;
        this.name = 'AuthRateLimitError';
    }
}

export async function clearAuthAttempts(realmName: string, kind: AuthAttemptKind, key: string) {
    await redisClient.del(toAttemptsKey(realmName, kind, key));
}

/**
 * Count first, then verify: increments the count first and throws `AuthRateLimitError` once the threshold is exceeded,
 * after which the caller must not verify; the count is cleared only after successful verification.
 * Must not be changed to "read the count, increment only on failure", otherwise a large number of concurrent guesses
 * would all pass the attempt check.
 */
export async function consumeAuthAttempt(realmName: string, kind: AuthAttemptKind, key: string) {
    const { limit, windowSeconds } = authRateLimits[kind];
    const redisKey = toAttemptsKey(realmName, kind, key);
    const [count] = await Promise.all([
        redisClient.incr(redisKey),
        redisClient.send(
            'EXPIRE',
            [
                redisKey,
                windowSeconds.toString(),
                'NX',
            ],
        ),
    ]);

    if (count > limit) throw new AuthRateLimitError(count === limit + 1);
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
                    request,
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
