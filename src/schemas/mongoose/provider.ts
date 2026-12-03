import * as s from '@kikiutils/mongoose/schema-builders';
import { getEnumNumberValues } from '@kikiutils/shared/enum';

import * as mongooseRefSchemas from './refs';

/**
 * Fields every provider model shares; models spread this and add their own (such as `priority` or `balance`).
 */
export function providerSchemaFields(codeEnum: Parameters<typeof getEnumNumberValues>[0]) {
    return {
        apiProxyUrl: s.string().trim().optional(),
        cacheKey: s.string().trim().unique().required(),
        code: s.number().enum(getEnumNumberValues(codeEnum)).immutable().required(),
        config: s.mixed().required(),
        createdByAdmin: mongooseRefSchemas.admin().required(),
        editedByAdmin: mongooseRefSchemas.admin().optional(),
        enabled: s.boolean().default(false).required(),
        name: s.string().maxlength(64).trim().unique().required(),
    };
}
