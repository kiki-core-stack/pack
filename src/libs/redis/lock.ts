import { createRedisScriptRunner } from '@kikiutils/shared/redis/script-runner';
import { nanoid } from 'nanoid';
import type { Promisable } from 'type-fest';

import { redisClient } from '../../connections/redis';
import * as redisScripts from '../../redis-scripts';
import { logger } from '../_internals/logger';

export type RedisLockExecutionResult<T> =
  | { acquired: false }
  | {
      acquired: true;
      value: T;
  };

export interface RedisLockContext {
    /**
     * Checks whether the key still belongs to this lock; does not guarantee the lock is still held during later
     * operations.
     */
    isOwned: () => Promise<boolean>;
    readonly key: string;
    readonly token: string;
}

const releaseRedisLockIfOwned = createRedisScriptRunner<number>(redisClient, redisScripts.lock.releaseIfOwned);

/**
 * Tries to take a fixed-duration claim; it is not released explicitly and waits for the TTL to expire.
 * The caller provides the full key name.
 */
export async function tryClaimRedisKey(key: string, ttlMilliseconds: number): Promise<boolean> {
    return !!await redisClient.set(key, '1', 'PX', ttlMilliseconds.toString(), 'NX');
}

/**
 * After the callback finishes (including when it throws), releases the lock only if it is still held; the caller
 * provides the full key name.
 * The lock is not renewed automatically and the callback is not cancelled; work exceeding the TTL may run concurrently
 * with other executors.
 * A failed release is only logged, and the lock waits for the TTL to expire.
 */
export async function tryWithRedisLock<T>(
    key: string,
    ttlMilliseconds: number,
    callback: (lock: RedisLockContext) => Promisable<T>,
): Promise<RedisLockExecutionResult<T>> {
    const token = nanoid();
    const acquired = await redisClient.set(key, token, 'PX', ttlMilliseconds.toString(), 'NX');
    if (!acquired) return { acquired: false };

    try {
        const value = await callback({
            isOwned: async () => await redisClient.get(key) === token,
            key,
            token,
        });

        return {
            acquired: true,
            value,
        };
    } finally {
        await releaseRedisLockIfOwned([key], [token]).catch((error: unknown) => {
            logger.error(
                'Failed to release Redis lock',
                {
                    error,
                    key,
                },
            );
        });
    }
}
