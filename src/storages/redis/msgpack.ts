import { createBunRedisAdapter } from '@kikiutils/shared/storages/redis/bun-adapter';
import { createRedisMsgpackStorage } from '@kikiutils/shared/storages/redis/msgpack';
import type { RedisLikeStorage as RedisMsgpackStorage } from '@kikiutils/shared/storages/redis/types';

import { redisClient } from '../../connections/redis';

export const redisMsgpackStorage: RedisMsgpackStorage = createRedisMsgpackStorage(createBunRedisAdapter(redisClient));
