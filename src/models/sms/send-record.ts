import { buildMongooseModel } from '@kikiutils/mongoose/builders';
import * as s from '@kikiutils/mongoose/schema-builders';
import type {
    BaseMongooseHydratedDocument,
    BaseMongoosePaginateModel,
} from '@kikiutils/mongoose/types';
import { getEnumNumberValues } from '@kikiutils/shared/enum';
import { Schema } from 'mongoose';

import { SmsSendRecordStatus } from '../../constants/sms';
import * as mongooseRefSchemas from '../../schemas/mongoose/refs';
import type { SmartDataToBaseMongooseDocType } from '../../types/data';
import type { SmsSendRecordData } from '../../types/data/sms';

export type SmsSendRecord = SmartDataToBaseMongooseDocType<SmsSendRecordData, 'provider'>;
export type SmsSendRecordDocument = BaseMongooseHydratedDocument<SmsSendRecord>;
type SmsSendRecordModel = BaseMongoosePaginateModel<SmsSendRecord>;

const schema = new Schema<SmsSendRecord, SmsSendRecordModel>({
    attemptId: s.string().trim().optional(),
    content: s.string().trim().required(),
    failureReason: s.string().trim().optional(),
    provider: mongooseRefSchemas.smsProvider().optional(),
    providerTransactionId: s.string().trim().optional(),
    sender: s.string().trim().optional(),
    status: s.number().default(SmsSendRecordStatus.Pending).enum(getEnumNumberValues(SmsSendRecordStatus)).required(),
    to: s.string().trim().required(),
});

schema.index({
    status: 1,
    updatedAt: 1,
    _id: 1,
});

export const SmsSendRecordModel = buildMongooseModel<SmsSendRecord, SmsSendRecordModel>(
    'sms.send_records',
    'SmsSendRecord',
    schema,
);
