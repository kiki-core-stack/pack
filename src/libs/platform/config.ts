import { cloneDeep } from 'es-toolkit';

import type { PlatformScope } from '../../constants/platform';
import type { PlatformConfigByScope } from '../../types/platform';

import { platformConfigCache } from './_internals/config';

/**
 * Call after writing a platform config; other instances apply it within about a second.
 */
export async function clearPlatformConfigCache(scope: PlatformScope) {
    await platformConfigCache.invalidate(scope);
}

export async function getPlatformConfig<S extends PlatformScope>(scope: S) {
    return cloneDeep(await platformConfigCache.get(scope)) as PlatformConfigByScope[S];
}
