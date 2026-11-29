import { buildMongooseModel } from '@kikiutils/mongoose/builders';
import * as s from '@kikiutils/mongoose/schema-builders';
import type {
    BaseMongooseHydratedDocument,
    BaseMongoosePaginateModel,
} from '@kikiutils/mongoose/types';
import { getEnumNumberValues } from '@kikiutils/shared/enum';
import { Schema } from 'mongoose';

import { EmailSendRecordStatus } from '../../constants/email';
import * as mongooseRefSchemas from '../../schemas/mongoose/refs';
import type { SmartDataToBaseMongooseDocType } from '../../types/data';
import type { EmailSendRecordData } from '../../types/data/email';

export type EmailSendRecord = SmartDataToBaseMongooseDocType<EmailSendRecordData, 'provider'>;
export type EmailSendRecordDocument = BaseMongooseHydratedDocument<EmailSendRecord>;
type EmailSendRecordModel = BaseMongoosePaginateModel<EmailSendRecord>;

const schema = new Schema<EmailSendRecord, EmailSendRecordModel>({
    attemptId: s.string().trim().optional(),
    content: s.string().trim().required(),
    failureReason: s.string().trim().optional(),
    from: s.string().trim().required(),
    provider: mongooseRefSchemas.emailProvider().optional(),
    providerTransactionId: s.string().trim().optional(),
    status: s.number().default(EmailSendRecordStatus.Pending).enum(getEnumNumberValues(EmailSendRecordStatus)).required(),
    subject: s.string().trim().required(),
    to: s.string().trim().required(),
});

schema.index({
    status: 1,
    updatedAt: 1,
    _id: 1,
});

export const EmailSendRecordModel = buildMongooseModel<EmailSendRecord, EmailSendRecordModel>(
    'email.send_records',
    'EmailSendRecord',
    schema,
);
