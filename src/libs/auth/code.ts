import { randomInt } from 'node:crypto';

import {
    cryptoSha256,
    timingSafeEqualStrings,
} from '@kikiutils/shared/crypto-hash';

import { redisClient } from '../../connections/redis';

import { authRedisKey } from './_internals/redis';
import {
    clearAuthAttempts,
    consumeAuthAttempt,
} from './rate-limit';

const authCodeTtlSeconds = 300;

/**
 * Generates a six-digit one-time verification code and returns the plaintext for the caller to send. For the same
 * `(purpose, subject)` only the latest code is valid; sending is rate limited per `(purpose, subject)`, throwing
 * `AuthRateLimitError` when exceeded.
 *
 * `subject` is whom the code is for: `principalId` for account operations; the recipient address itself when there is
 * no account yet (e.g. verifying a recipient address at registration).
 */
export async function createAuthCode(realmName: string, purpose: string, subject: string) {
    await consumeAuthAttempt(realmName, 'codeSendBySubject', toAttemptsKey(purpose, subject));
    const code = randomInt(1_000_000).toString().padStart(6, '0');
    await redisClient.set(
        toCodeKey(realmName, purpose, subject),
        hashCode(realmName, purpose, subject, code),
        'EX',
        authCodeTtlSeconds.toString(),
    );

    return code;
}

function hashCode(realmName: string, purpose: string, subject: string, code: string) {
    return cryptoSha256(`${realmName}:${purpose}:${subject}:${code}`);
}

function toAttemptsKey(purpose: string, subject: string) {
    return `${purpose}:${subject}`;
}

// The subject may contain client-supplied strings; hash it before using it as the Redis key to keep a fixed length.
function toCodeKey(realmName: string, purpose: string, subject: string) {
    return authRedisKey(realmName, 'code', purpose, cryptoSha256(subject));
}

/**
 * Verifies a one-time verification code. Counts first, then compares; after it passes, successful deletion is the sole
 * condition for allowing it, so the same code can succeed only once.
 * Guesses are counted per `(purpose, subject)` and reset only after passing; sending a new code does not reset them,
 * otherwise anyone could get more guesses by resending.
 * Once the threshold is exceeded, the current code is invalidated and `AuthRateLimitError` is thrown.
 */
export async function verifyAuthCode(realmName: string, purpose: string, subject: string, code: string) {
    const attemptsKey = toAttemptsKey(purpose, subject);
    const codeKey = toCodeKey(realmName, purpose, subject);
    try {
        await consumeAuthAttempt(realmName, 'codeBySubject', attemptsKey);
    } catch (error) {
        await redisClient.del(codeKey);
        throw error;
    }

    const storedHash = await redisClient.get(codeKey);
    if (storedHash === null || !timingSafeEqualStrings(storedHash, hashCode(realmName, purpose, subject, code))) {
        return false;
    }

    if (await redisClient.del(codeKey) !== 1) return false;
    await clearAuthAttempts(realmName, 'codeBySubject', attemptsKey);
    return true;
}
