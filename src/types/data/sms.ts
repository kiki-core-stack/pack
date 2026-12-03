import type { BaseMongooseModelData } from '@kikiutils/mongoose/types/data';

import type { SendRecordStatus } from '../../constants/send-record';
import type { SmsProviderConfigVariant } from '../sms';

import type { WithAdminAuditData } from './';

export type SmsProviderData = SmsProviderBaseData & SmsProviderConfigVariant;

export interface SmsProviderBaseData extends BaseMongooseModelData, WithAdminAuditData {
    apiProxyUrl?: string;
    balance?: string;
    cacheKey: string;
    enabled: boolean;
    name: string;
    priority: number;
    usedAt?: string;
}

export interface SmsSendRecordData extends BaseMongooseModelData {
    attemptId?: string;
    content: string;
    failureReason?: string;
    provider?: Partial<SmsProviderData>;
    providerTransactionId?: string;
    sender?: string;
    status: SendRecordStatus;
    to: string;
}
