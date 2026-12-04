import {
    availableParallelism,
    totalmem,
} from 'node:os';

import { Semaphore } from 'es-toolkit';

/**
 * 64 MiB and 3 iterations per the RFC 9106 low-memory recommendation; Bun only supports parallelism 1.
 * Existing hashes stay verifiable after changing the parameters; `isArgon2PasswordHashOutdated` decides whether to
 * rehash.
 */
const argon2HashOptions = {
    algorithm: 'argon2id',
    memoryCost: 64 * 1024,
    timeCost: 3,
} as const satisfies Bun.Password.Argon2Algorithm;

/**
 * Each hash/verify uses about `memoryCost` of memory. The concurrency is the smaller of 1/8 of the available memory and
 * the CPU core count (at least 1), so a burst of concurrent logins cannot exhaust memory; requests over the limit
 * queue up.
 * Available memory is the smaller of the host and cgroup limits; CPU quota is not taken into account for the core
 * count.
 */
const availableMemoryBytes = Math.min(totalmem(), process.constrainedMemory() || Infinity);
const argon2MemoryCostBytes = argon2HashOptions.memoryCost * 1024;
const argon2Semaphore = new Semaphore(
    Math.max(1, Math.min(availableParallelism(), Math.floor(availableMemoryBytes / 8 / argon2MemoryCostBytes))),
);

const argon2HashParamsPattern = /^\$argon2id\$v=\d+\$m=(\d+),t=(\d+),p=\d+\$/;
// A valid PHC encoding makes even the first missing-account check pay for exactly one verification.
// Only the cost parameters matter: a missing hash always returns false.
const missingPasswordHash = `$argon2id$v=19$m=${argon2HashOptions.memoryCost},t=${argon2HashOptions.timeCost},p=1`
  + '$9684zkYnd2ToYHwE/wS8K+hH/Zm+hSbzRWcf6AXzCFI$hfw4nohxDBMNfFTP6NR85Owp5omvKaVAIfJqB1AqKbg';

export async function hashPasswordWithArgon2(password: string) {
    // Bun converts non-string values to strings before hashing (e.g. null becomes "null"), so they must be rejected
    // here.
    if (typeof password !== 'string') throw new TypeError('Password must be a string');
    return await withArgon2Semaphore(async () => await Bun.password.hash(password, argon2HashOptions));
}

export function isArgon2PasswordHashOutdated(hashed: string) {
    const match = argon2HashParamsPattern.exec(hashed);
    return (
        !match
        || Number(match[1]) !== argon2HashOptions.memoryCost
        || Number(match[2]) !== argon2HashOptions.timeCost
    );
}

/**
 * When `hashed` is undefined (e.g. the account does not exist), verify against a dummy hash with the same parameters
 * and return false, so the response time matches that of an existing account.
 * Returns false when the hash format is invalid.
 */
export async function verifyPasswordWithArgon2(hashed: string | undefined, input: string) {
    const verified = await withArgon2Semaphore(
        async () => await Bun.password.verify(input, hashed ?? missingPasswordHash, argon2HashOptions.algorithm).catch(() => false),
    );

    return hashed !== undefined && verified;
}

async function withArgon2Semaphore<T>(operation: () => Promise<T>) {
    await argon2Semaphore.acquire();
    try {
        return await operation();
    } finally {
        argon2Semaphore.release();
    }
}
