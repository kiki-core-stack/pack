import { createLruKeyedStore } from '@kikiutils/shared/storages/lru/keyed-store';

import type { File } from '../../models/file';
import { lruCache } from '../../storages/lru';

/**
 * Stores the `toObject()` result of File documents keyed by `_id` and the serialized projection.
 */
export const document = /* @__PURE__ */ createLruKeyedStore<Partial<File>>(lruCache)(
    (id: string, projectionKey: string) => `file:document:${id}:${projectionKey}`,
);
