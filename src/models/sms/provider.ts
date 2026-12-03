import { buildMongooseModel } from '@kikiutils/mongoose/builders';
import * as s from '@kikiutils/mongoose/schema-builders';
import type {
    BaseMongooseHydratedDocument,
    BaseMongoosePaginateModel,
} from '@kikiutils/mongoose/types';
import { Schema } from 'mongoose';

import { SmsProviderCode } from '../../constants/sms';
import { providerSchemaFields } from '../../schemas/mongoose/provider';
import type { SmartDataToBaseMongooseDocType } from '../../types/data';
import type { SmsProviderBaseData } from '../../types/data/sms';
import type { SmsProviderConfigVariant } from '../../types/sms';

export type SmsProvider = SmartDataToBaseMongooseDocType<SmsProviderBaseData, never, 'usedAt'> & SmsProviderConfigVariant;
export type SmsProviderDocument = BaseMongooseHydratedDocument<SmsProvider>;
type SmsProviderModel = BaseMongoosePaginateModel<SmsProvider>;

const schema = new Schema<SmsProvider, SmsProviderModel>({
    ...providerSchemaFields(SmsProviderCode),
    balance: s.decimal128().toFixedOnSet(6).setToStringGetter().optional(),
    priority: s.int32().default(0).required(),
    // Set before the first send; deletion only removes providers without it.
    usedAt: s.date().optional(),
});

export const SmsProviderModel = buildMongooseModel<SmsProvider, SmsProviderModel>(
    'sms.providers',
    'SmsProvider',
    schema,
);
