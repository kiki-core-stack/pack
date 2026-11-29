import { buildMongooseModel } from '@kikiutils/mongoose/builders';
import * as s from '@kikiutils/mongoose/schema-builders';
import type {
    BaseMongooseHydratedDocument,
    BaseMongoosePaginateModel,
} from '@kikiutils/mongoose/types';
import { getEnumNumberValues } from '@kikiutils/shared/enum';
import { Schema } from 'mongoose';

import { EmailProviderCode } from '../../constants/email';
import * as mongooseRefSchemas from '../../schemas/mongoose/refs';
import type { SmartDataToBaseMongooseDocType } from '../../types/data';
import type { EmailProviderBaseData } from '../../types/data/email';
import type { EmailProviderConfigVariant } from '../../types/email';

export type EmailProvider = EmailProviderConfigVariant & SmartDataToBaseMongooseDocType<EmailProviderBaseData, never, 'usedAt'>;
export type EmailProviderDocument = BaseMongooseHydratedDocument<EmailProvider>;
type EmailProviderModel = BaseMongoosePaginateModel<EmailProvider>;

const schema = new Schema<EmailProvider, EmailProviderModel>({
    apiProxyUrl: s.string().trim().optional(),
    cacheKey: s.string().trim().unique().required(),
    code: s.number().enum(getEnumNumberValues(EmailProviderCode)).immutable().required(),
    config: s.mixed().required(),
    createdByAdmin: mongooseRefSchemas.admin().required(),
    editedByAdmin: mongooseRefSchemas.admin().optional(),
    enabled: s.boolean().default(false).required(),
    name: s.string().maxlength(64).trim().unique().required(),
    priority: s.int32().default(0).required(),
    // Set before the first send; deletion only removes providers without it.
    usedAt: s.date().optional(),
});

export const EmailProviderModel = buildMongooseModel<EmailProvider, EmailProviderModel>(
    'email.providers',
    'EmailProvider',
    schema,
);
