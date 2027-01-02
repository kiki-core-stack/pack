import type { AxiosInstance } from 'axios';
import { cloneDeep } from 'es-toolkit';

import type { SmsProviderCode } from '../../constants/sms';
import { createProviderHttpClient } from '../../libs/provider/http-client';
import type { SmsProvider } from '../../models/sms/provider';
import type { SmsSendRecord } from '../../models/sms/send-record';
import type { SmsProviderConfigByCode } from '../../types/sms';

export abstract class BaseSmsProvider<C extends SmsProviderCode> {
    readonly #closeHttpClient: () => void;

    protected readonly axiosInstance: AxiosInstance;
    protected readonly config: SmsProviderConfigByCode[C];

    constructor(provider: SmsProvider) {
        // eslint-disable-next-line ts/no-unnecessary-type-assertion -- Provider configs are only assignable while every code shares one shape.
        this.config = cloneDeep(provider.config) as SmsProviderConfigByCode[C];
        const httpClient = createProviderHttpClient({
            apiProxyUrl: provider.apiProxyUrl,
            baseURL: this.config.apiUrl,
        });

        this.axiosInstance = httpClient.axiosInstance;
        this.#closeHttpClient = httpClient.close;
    }

    close() {
        this.#closeHttpClient();
    }

    /**
     * Remaining points as reported by the provider, as a decimal string; units differ per provider.
     */
    abstract getAccountBalance(signal?: AbortSignal): Promise<string>;

    abstract send(sendRecord: SmsSendRecord, signal?: AbortSignal): Promise<{ transactionId?: string }>;
}
