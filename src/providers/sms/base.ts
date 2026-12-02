import axios from 'axios';
import type { AxiosInstance } from 'axios';
import { cloneDeep } from 'es-toolkit';

import type { SmsProviderCode } from '../../constants/sms';
import type { SmsSendRecord } from '../../models/sms/send-record';
import type { SmsProviderConfigByCode } from '../../types/sms';
import type { AxiosProxyAgents } from '../utils/axios';
import { createAxiosProxyAgentOptions } from '../utils/axios';

import type { LeanedSmsProvider } from './';

export abstract class BaseSmsProvider<C extends SmsProviderCode> {
    readonly #axiosProxyAgents: AxiosProxyAgents;

    protected readonly axiosInstance: AxiosInstance;
    protected readonly config: SmsProviderConfigByCode[C];

    constructor(provider: LeanedSmsProvider) {
        // eslint-disable-next-line ts/no-unnecessary-type-assertion -- Provider configs are only assignable while every code shares one shape.
        this.config = cloneDeep(provider.config) as SmsProviderConfigByCode[C];
        this.#axiosProxyAgents = createAxiosProxyAgentOptions(provider.apiProxyUrl);
        this.axiosInstance = axios.create({
            baseURL: this.config.apiUrl,
            proxy: false,
            ...this.#axiosProxyAgents,
        });
    }

    close() {
        this.#axiosProxyAgents.httpAgent?.destroy();
        this.#axiosProxyAgents.httpsAgent?.destroy();
    }

    /**
     * Remaining points as reported by the provider, as a decimal string; units differ per provider.
     */
    abstract getAccountBalance(signal?: AbortSignal): Promise<string>;

    abstract sendSms(sendRecord: SmsSendRecord, signal?: AbortSignal): Promise<{ transactionId?: string }>;
}
