import { PrecisionNumber } from '@kikiutils/shared/classes/precision-number';
import { getErrorMessage } from '@kikiutils/shared/general';
import type { AxiosResponse } from 'axios';
import { isAxiosError } from 'axios';

import type { SmsProviderCode } from '../../constants/sms';
import { ProviderError } from '../../libs/provider/errors/provider-error';
import { createProviderErrorFromHttpError } from '../../libs/provider/http-error';
import type { SmsSendRecord } from '../../models/sms/send-record';

import { BaseSmsProvider } from './base';

import type { LeanedSmsProvider } from './';

interface ResponseData {
    accountPoint: string | undefined;
    message: string | undefined;
    raw: string;
    statusCode: string | undefined;
    transactionId: string | undefined;
}

const apiErrorResponseCodeToMessageMap: Readonly<Record<string, string>> = {
    '-9': '系統錯誤',
    '-8': '預約時間格式錯誤',
    '-7': '帳號停用',
    '-6': 'IP 未授權',
    '-5': 'API 參數錯誤',
    '-4': '內容空白或格式錯誤',
    '-3': '目標門號錯誤',
    '-2': '帳號餘額不足',
    '-1': '帳號或密碼錯誤',
};

const retryableApiErrorResponseCodes = new Set(['-9']);

export class SmsMitakeProvider extends BaseSmsProvider<SmsProviderCode.Mitake> {
    constructor(provider: LeanedSmsProvider) {
        super(provider);
    }

    #parseResponse(raw: string): ResponseData {
        const data: Record<string, string> = {};
        for (const line of raw.split(/\r?\n/)) {
            const trimmedLine = line.trim();
            if (!trimmedLine || /^\[.+\]$/.test(trimmedLine)) continue;
            const separatorIndex = trimmedLine.indexOf('=');
            if (separatorIndex < 0) continue;
            data[trimmedLine.slice(0, separatorIndex).trim().toLowerCase()] = trimmedLine
                .slice(separatorIndex + 1)
                .trim();
        }

        return {
            accountPoint: data.accountpoint,
            message: data.statusstr ?? data.errmsg,
            raw,
            statusCode: data.statuscode,
            transactionId: data.msgid,
        };
    }

    async getAccountBalance(signal?: AbortSignal) {
        let response: AxiosResponse<string>;
        try {
            response = await this.axiosInstance.post(
                '/b2c/mtk/SmQuery',
                {
                    password: this.config.password,
                    username: this.config.username,
                },
                {
                    headers: { 'content-type': 'application/x-www-form-urlencoded' },
                    responseType: 'text',
                    ...signal ? { signal } : {},
                    transformRequest: (data: Record<string, string>) => new URLSearchParams(data).toString(),
                },
            );
        } catch (error) {
            // A balance query does not make the provider act on anything.
            throw new ProviderError(
                getErrorMessage(error),
                {
                    cause: error,
                    outcome: 'not-accepted',
                },
            );
        }

        const parsedResponse = this.#parseResponse(response.data);
        const balance = PrecisionNumber.tryFrom(parsedResponse.accountPoint, 6);
        if (!balance) {
            throw new ProviderError(
                parsedResponse.message
                ?? (parsedResponse.statusCode ? apiErrorResponseCodeToMessageMap[parsedResponse.statusCode] : undefined)
                ?? `回應格式錯誤：${parsedResponse.raw}`,
                { outcome: 'not-accepted' },
            );
        }

        return balance.toString();
    }

    async send(smsSendRecord: SmsSendRecord, signal?: AbortSignal) {
        if (signal?.aborted) {
            throw new ProviderError(
                'Delivery cancelled before SMS call',
                {
                    outcome: 'not-accepted',
                    retryable: true,
                },
            );
        }

        let response: AxiosResponse | undefined;
        let responseError: unknown;
        try {
            response = await this.axiosInstance.post(
                '/b2c/mtk/SmSend',
                {
                    dstaddr: smsSendRecord.to,
                    password: this.config.password,
                    // Mitake takes ASCII 6 as the line break of the message body.
                    smbody: smsSendRecord.content.replaceAll(/\r?\n/g, String.fromCharCode(6)),
                    username: this.config.username,
                },
                {
                    headers: { 'content-type': 'application/x-www-form-urlencoded' },
                    params: { CharsetURL: 'UTF-8' },
                    responseType: 'text',
                    ...signal ? { signal } : {},
                    transformRequest: (data: Record<string, string>) => new URLSearchParams(data).toString(),
                },
            );
        } catch (error) {
            if (!isAxiosError(error) || !error.response) throw createProviderErrorFromHttpError(error);
            else {
                response = error.response;
                responseError = error;
            }
        }

        const parsedResponse = this.#parseResponse(String(response?.data ?? ''));
        if (!parsedResponse.statusCode) {
            if (responseError) throw createProviderErrorFromHttpError(responseError);
            throw new ProviderError(`回應格式錯誤：${parsedResponse.raw}`, { outcome: 'unknown' });
        }

        if (parsedResponse.statusCode !== '0' && parsedResponse.statusCode !== '1') {
            throw new ProviderError(
                parsedResponse.message
                ?? apiErrorResponseCodeToMessageMap[parsedResponse.statusCode]
                ?? `發送失敗：${parsedResponse.statusCode}`,
                {
                    outcome: 'not-accepted',
                    retryable: retryableApiErrorResponseCodes.has(parsedResponse.statusCode),
                },
            );
        }

        return parsedResponse.transactionId === undefined ? {} : { transactionId: parsedResponse.transactionId };
    }
}
