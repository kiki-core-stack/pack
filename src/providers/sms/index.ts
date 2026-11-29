import type { GetLeanResultType } from 'mongoose';

import { SmsProviderCode } from '../../constants/sms';
import type {
    SmsProvider,
    SmsProviderDocument,
} from '../../models/sms/provider';

import type { BaseSmsProvider } from './base';
import { SmsProviderError } from './error';
import { SmsMitakeProvider } from './mitake';
import { SmsTwSmsProvider } from './tw-sms';

export type LeanedSmsProvider = GetLeanResultType<SmsProvider, SmsProviderDocument, 'findOne'>;

// Constants/Variables
const instances = new Map<string, BaseSmsProvider<SmsProviderCode>>();
const providerCodeToInstanceClassMap = {
    [SmsProviderCode.Mitake]: SmsMitakeProvider,
    [SmsProviderCode.TwSms]: SmsTwSmsProvider,
} as const;

// Functions
export async function closeSmsProviderInstances() {
    const results = await Promise.allSettled(
        [...instances.values()].map(async (instance) => await Promise.resolve().then(() => instance.close())),
    );

    instances.clear();
    const errors = results.filter((result) => result.status === 'rejected').map((result): unknown => result.reason);
    if (errors.length) throw new AggregateError(errors, 'Sms provider cleanup failed');
}

export function getOrCreateSmsProviderInstance(provider: LeanedSmsProvider) {
    let instance = instances.get(provider.cacheKey);
    if (instance) return instance;
    const InstanceClass = providerCodeToInstanceClassMap[provider.code];
    if (!InstanceClass) throw new SmsProviderError('Unsupported Sms provider', 'not-accepted');
    instances.set(provider.cacheKey, instance = new InstanceClass(provider));
    return instance;
}
