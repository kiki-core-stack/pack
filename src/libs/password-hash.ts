import {
    availableParallelism,
    totalmem,
} from 'node:os';

import { Semaphore } from 'es-toolkit';
import type { Tagged } from 'type-fest';

export type PasswordHash = Tagged<string, 'PasswordHash'>;

// Constants/Variables

/**
 * RFC 9106 low-memory recommendation; Bun only supports parallelism 1. Changing these does not rehash existing hashes,
 * which keep verifying with their own parameters.
 */
const argon2Options = {
    algorithm: 'argon2id',
    memoryCost: 64 * 1024,
    timeCost: 3,
} as const satisfies Bun.Password.Argon2Algorithm;

const argon2MemoryCostBytes = argon2Options.memoryCost * 1024;
const availableMemoryBytes = Math.min(totalmem(), process.constrainedMemory() || Infinity);
// Keeps a burst of logins from exhausting memory; CPU quota is not taken into account.
const argon2Semaphore = new Semaphore(
    Math.max(1, Math.min(availableParallelism(), Math.floor(availableMemoryBytes / 8 / argon2MemoryCostBytes))),
);

const passwordHashPattern = /^\$argon2id\$v=\d+\$m=\d+,t=\d+,p=\d+\$[A-Za-z0-9+/]+\$[A-Za-z0-9+/]+$/;
// Must stay a valid hash with the current cost, so a check without a stored hash costs as much as a real one.
const timingDummyHash = `$argon2id$v=19$m=${argon2Options.memoryCost},t=${argon2Options.timeCost},p=1`
  + '$9684zkYnd2ToYHwE/wS8K+hH/Zm+hSbzRWcf6AXzCFI$hfw4nohxDBMNfFTP6NR85Owp5omvKaVAIfJqB1AqKbg';

// Functions

/**
 * For the `set` of mongoose password fields, not `validate`: validators do not run on updates by default.
 */
export function ensurePasswordHash<T extends null | string | undefined>(value: T) {
    if (value !== null && value !== undefined && !passwordHashPattern.test(value)) {
        throw new TypeError('Password must be hashed with `hashPassword()` before it is written');
    }

    return value;
}

export async function hashPassword(password: string) {
    return await withArgon2Semaphore(async () => await Bun.password.hash(password, argon2Options)) as PasswordHash;
}

/**
 * Without `hash` (e.g. the account does not exist) still pays one verification, then returns false.
 */
export async function verifyPasswordHash(hash: PasswordHash | undefined, password: string) {
    const verified = await withArgon2Semaphore(
        async () => await Bun.password.verify(password, hash ?? timingDummyHash, argon2Options.algorithm).catch(() => false),
    );

    return hash !== undefined && verified;
}

async function withArgon2Semaphore<T>(operation: () => Promise<T>) {
    await argon2Semaphore.acquire();
    try {
        return await operation();
    } finally {
        argon2Semaphore.release();
    }
}
