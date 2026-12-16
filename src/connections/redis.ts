import { RedisClient } from 'bun';

const { REDIS_URL } = process.env;
// The server must never evict keys without a TTL (`noeviction` or `volatile-*`; Dragonfly: keep `cache_mode` off): an evicted auth session generation counter resets and revives kicked sessions not yet cleaned up.
export const redisClient = new RedisClient(REDIS_URL || 'redis://127.0.0.1:6379', { maxRetries: 4294967295 });
