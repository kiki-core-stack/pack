import { EnhancedDate } from '@kikiutils/shared/classes/enhanced-date';
import { createRedisScriptRunner } from '@kikiutils/shared/redis/script-runner';
import { createRedisKeyedStore } from '@kikiutils/shared/storages/redis/keyed-store';
import { LRUCache } from 'lru-cache';

import { redisClient } from '../../connections/redis';
import { projectRedisKeyPrefix } from '../../constants';
import * as redisScripts from '../../redis-scripts';
import { redisMsgpackStorage } from '../../storages/redis/msgpack';

interface LocalCacheEntry<T> extends SharedCacheValue<T> {
    checkedAt: number;
    loadedAt: number;
}

interface SharedCacheValue<T> {
    value: T;
    version: string;
}

export interface VersionedCacheDependency {
    /**
     * Registers `clearLocal`, which is called when a depended-on entry is invalidated within the same instance.
     */
    readonly addDependent: (clearLocal: () => void) => void;
    readonly getVersionKeys: () => string[];
}

export interface VersionedCacheOptions<P extends unknown[], T> {
    /**
     * Other cache entries this cache depends on; a version change in any of them invalidates this cache.
     * When a depended-on cache is invalidated within the same instance, the local entries of this cache are cleared as
     * well.
     */
    dependsOn?: VersionedCacheDependency[];

    /**
     * Seconds to retain a load-failure error, during which the same error is thrown directly; failures are not cached
     * when unset.
     */
    failureTtlSeconds?: number;

    /**
     * Generates the entry key from the parameters; when unset, the cache is a single-entry cache.
     */
    key?: (...args: P) => string;
    load: (...args: P) => Promise<T>;

    /**
     * Local cache: checks the version against Redis every `revalidateIntervalSeconds` and forces a reload after
     * `maxAgeSeconds`.
     */
    local?: {
        max?: number;
        maxAgeSeconds: number;
        revalidateIntervalSeconds: number;
    };

    /**
     * Part of the Redis key name; must be unique across caches.
     */
    name: string;

    /**
     * When set, load results are written to Redis as msgpack and shared across instances (values must be serializable).
     */
    redisTtlSeconds?: number;
}

const incrementCacheVersion = createRedisScriptRunner<number>(redisClient, redisScripts.cache.incrementVersion);

/**
 * Versioned cache: invalidation increments a version number in Redis instead of deleting data.
 *
 * The version is read before loading and the stored value carries that version; on read, a version mismatch means
 * invalid. So a stale value written back later by a load that started before the cache was cleared (including from
 * other instances) is never used, and invalidating everything only increments one namespace version, with no need to
 * scan and delete all keys.
 *
 * Failing to read the version or load throws (fail-closed); the caller decides how to respond.
 */
export class VersionedCache<P extends unknown[], T> {
    /**
     * `clearLocal` of other caches that depend on this cache, keyed by the entry key they depend on.
     */
    readonly #dependents = new Map<() => void, Set<string>>();
    readonly #failures: LRUCache<string, { error: unknown }> | undefined;
    readonly #localEntries: LRUCache<string, LocalCacheEntry<T>> | undefined;
    readonly #localMaxAgeMilliseconds: number;
    readonly #localRevalidateIntervalMilliseconds: number;
    readonly #options: VersionedCacheOptions<P, T>;
    readonly #pendingLoads = new Map<string, Promise<T>>();
    readonly #sharedValues;
    readonly #versionKeyTtlMilliseconds: number;
    #generation = 0;

    constructor(options: VersionedCacheOptions<P, T>) {
        this.#options = options;
        if (options.failureTtlSeconds) {
            this.#failures = new LRUCache({
                max: 1000,
                ttl: options.failureTtlSeconds * 1000,
            });
        }

        if (options.local) this.#localEntries = new LRUCache({ max: options.local.max ?? 1000 });
        this.#localMaxAgeMilliseconds = (options.local?.maxAgeSeconds ?? 0) * 1000;
        this.#localRevalidateIntervalMilliseconds = (options.local?.revalidateIntervalSeconds ?? 0) * 1000;
        if (options.redisTtlSeconds) {
            this.#sharedValues = createRedisKeyedStore<SharedCacheValue<T>>(redisMsgpackStorage)(
                (entryKey: string) => this.#getRedisKey('cache', entryKey),
            );
        }

        // The entry version must outlive any value written with an older version, so an old value is not mistaken for
        // the latest after expiry resets it to zero.
        this.#versionKeyTtlMilliseconds = Math.max((options.redisTtlSeconds ?? 0) * 1000, this.#localMaxAgeMilliseconds)
          + 60 * 60 * 1000;

        const clearLocal = () => this.#clearLocal();
        for (const dependency of options.dependsOn ?? []) dependency.addDependent(clearLocal);
    }

    /**
     * When `entryKey` is not specified, the whole cache is invalidated.
     */
    #clearDependentsLocal(entryKey?: string) {
        for (const [clearLocal, entryKeys] of this.#dependents) {
            if (entryKey === undefined || entryKeys.has(entryKey)) clearLocal();
        }
    }

    #clearLocal() {
        this.#generation++;
        this.#localEntries?.clear();
        this.#failures?.clear();
        this.#pendingLoads.clear();
        this.#clearDependentsLocal();
    }

    #getEntryKey(args: P) {
        return this.#options.key?.(...args) ?? '';
    }

    #getRedisKey(type: 'cache' | 'cacheVersion', entryKey = '') {
        const key = `${projectRedisKeyPrefix}:${type}:${this.#options.name}`;
        return entryKey ? `${key}:${entryKey}` : key;
    }

    #getVersionKeys(entryKey: string): string[] {
        const keys = [this.#getRedisKey('cacheVersion')];
        if (entryKey) keys.push(this.#getRedisKey('cacheVersion', entryKey));
        for (const dependency of this.#options.dependsOn ?? []) {
            keys.push(...dependency.getVersionKeys());
        }

        return keys;
    }

    async #loadEntry(args: P, entryKey: string) {
        const generation = this.#generation;
        try {
            const [version, sharedValue] = await Promise.all([
                this.#readVersion(entryKey),
                this.#sharedValues?.getItem(entryKey),
            ]);

            const now = EnhancedDate.now();
            const localEntry = this.#localEntries?.get(entryKey);
            if (localEntry?.version === version && now - localEntry.loadedAt < this.#localMaxAgeMilliseconds) {
                localEntry.checkedAt = now;
                return localEntry.value;
            }

            let value: T;
            if (sharedValue?.version === version) value = sharedValue.value;
            else {
                value = await this.#options.load(...args);
                if (this.#sharedValues) {
                    await this.#sharedValues.setItemWithTtl(
                        this.#options.redisTtlSeconds!,
                        {
                            value,
                            version,
                        },
                        entryKey,
                    );
                }
            }

            // If invalidated during loading, do not write locally; the cross-instance case is handled by the next
            // version check.
            if (generation === this.#generation) {
                this.#localEntries?.set(
                    entryKey,
                    {
                        checkedAt: now,
                        loadedAt: now,
                        value,
                        version,
                    },
                );
            }

            return value;
        } catch (error) {
            if (generation === this.#generation) this.#failures?.set(entryKey, { error });
            throw error;
        }
    }

    async #readVersion(entryKey: string) {
        const versions = await redisClient.send('MGET', this.#getVersionKeys(entryKey)) as Array<null | string>;
        return versions.map((version) => version ?? '0').join(':');
    }

    asDependency(...args: P): VersionedCacheDependency {
        const entryKey = this.#getEntryKey(args);
        return {
            addDependent: (clearLocal) => {
                const entryKeys = this.#dependents.get(clearLocal);
                if (entryKeys) entryKeys.add(entryKey);
                else this.#dependents.set(clearLocal, new Set([entryKey]));
            },
            getVersionKeys: () => this.#getVersionKeys(entryKey),
        };
    }

    async get(...args: P): Promise<T> {
        const entryKey = this.#getEntryKey(args);
        const localEntry = this.#localEntries?.get(entryKey);
        if (localEntry) {
            const now = EnhancedDate.now();
            if (
                now - localEntry.checkedAt < this.#localRevalidateIntervalMilliseconds
                && now - localEntry.loadedAt < this.#localMaxAgeMilliseconds
            ) return localEntry.value;
        }

        const failure = this.#failures?.get(entryKey);
        if (failure) throw failure.error;
        let pendingLoad = this.#pendingLoads.get(entryKey);
        if (!pendingLoad) {
            const load = this.#loadEntry(args, entryKey).finally(() => {
                if (this.#pendingLoads.get(entryKey) === load) this.#pendingLoads.delete(entryKey);
            });

            this.#pendingLoads.set(entryKey, pendingLoad = load);
        }

        return await pendingLoad;
    }

    async invalidate(...args: P) {
        if (!this.#options.key) return await this.invalidateAll();
        const entryKey = this.#getEntryKey(args);
        await incrementCacheVersion([this.#getRedisKey('cacheVersion', entryKey)], [this.#versionKeyTtlMilliseconds.toString()]);
        // Local state must be cleared only after the version is incremented, so an in-flight load cannot write a stale
        // value back after the clear.
        this.#generation++;
        this.#localEntries?.delete(entryKey);
        this.#failures?.delete(entryKey);
        this.#pendingLoads.delete(entryKey);
        this.#clearDependentsLocal(entryKey);
    }

    async invalidateAll() {
        await incrementCacheVersion([this.#getRedisKey('cacheVersion')], ['0']);
        this.#clearLocal();
    }
}
