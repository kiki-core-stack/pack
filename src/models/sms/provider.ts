import { buildMongooseModel } from '@kikiutils/mongoose/builders';
import * as s from '@kikiutils/mongoose/schema-builders';
import type {
    BaseMongooseHydratedDocument,
    BaseMongoosePaginateModel,
} from '@kikiutils/mongoose/types';
import { getEnumNumberValues } from '@kikiutils/shared/enum';
import { Schema } from 'mongoose';

import { SmsProviderCode } from '../../constants/sms';
import * as mongooseRefSchemas from '../../schemas/mongoose/refs';
import type { SmartDataToBaseMongooseDocType } from '../../types/data';
import type { SmsProviderBaseData } from '../../types/data/sms';
import type { SmsProviderConfigVariant } from '../../types/sms';

export type SmsProvider = SmartDataToBaseMongooseDocType<SmsProviderBaseData, never, 'usedAt'> & SmsProviderConfigVariant;
export type SmsProviderDocument = BaseMongooseHydratedDocument<SmsProvider>;
type SmsProviderModel = BaseMongoosePaginateModel<SmsProvider>;

const schema = new Schema<SmsProvider, SmsProviderModel>({
    apiProxyUrl: s.string().trim().optional(),
    balance: s.decimal128().toFixedOnSet(6).setToStringGetter().optional(),
    cacheKey: s.string().trim().unique().required(),
    code: s.number().enum(getEnumNumberValues(SmsProviderCode)).immutable().required(),
    config: s.mixed().required(),
    createdByAdmin: mongooseRefSchemas.admin().required(),
    editedByAdmin: mongooseRefSchemas.admin().optional(),
    enabled: s.boolean().default(false).required(),
    name: s.string().maxlength(64).trim().unique().required(),
    priority: s.int32().default(0).required(),
    // Set before the first send; deletion only removes providers without it.
    usedAt: s.date().optional(),
});

export const SmsProviderModel = buildMongooseModel<SmsProvider, SmsProviderModel>(
    'sms.providers',
    'SmsProvider',
    schema,
);
