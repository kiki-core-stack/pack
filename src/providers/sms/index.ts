import type { GetLeanResultType } from 'mongoose';

import { SmsProviderCode } from '../../constants/sms';
import { createProviderRegistry } from '../../libs/provider/registry';
import type {
    SmsProvider,
    SmsProviderDocument,
} from '../../models/sms/provider';

import type { BaseSmsProvider } from './base';
import { SmsMitakeProvider } from './mitake';
import { SmsTwSmsProvider } from './tw-sms';

export type LeanedSmsProvider = GetLeanResultType<SmsProvider, SmsProviderDocument, 'findOne'>;

export const smsProviders = createProviderRegistry<LeanedSmsProvider, BaseSmsProvider<SmsProviderCode>>({
    classes: {
        [SmsProviderCode.Mitake]: SmsMitakeProvider,
        [SmsProviderCode.TwSms]: SmsTwSmsProvider,
    },
});
