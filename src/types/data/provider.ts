import type { BaseMongooseModelData } from '@kikiutils/mongoose/types/data';

import type { WithAdminAuditData } from './';

/**
 * Data of the fields from `providerSchemaFields`, except `code` and `config`, which the provider's config variant adds.
 */
export interface ProviderBaseData extends BaseMongooseModelData, WithAdminAuditData {
    apiProxyUrl?: string | undefined;
    cacheKey: string;
    enabled: boolean;
    name: string;
}
