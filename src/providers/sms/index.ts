import { SmsProviderCode } from '../../constants/sms';
import { createProviderRegistry } from '../../libs/provider/registry';
import type { SmsProvider } from '../../models/sms/provider';

import type { BaseSmsProvider } from './base';
import { SmsMitakeProvider } from './mitake';
import { SmsTwSmsProvider } from './tw-sms';

export const smsProviders = createProviderRegistry<SmsProvider, BaseSmsProvider<SmsProviderCode>>({
    classes: {
        [SmsProviderCode.Mitake]: SmsMitakeProvider,
        [SmsProviderCode.TwSms]: SmsTwSmsProvider,
    },
});
