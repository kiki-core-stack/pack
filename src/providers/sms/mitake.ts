import { PrecisionNumber } from '@kikiutils/shared/classes/precision-number';
import { getErrorMessage } from '@kikiutils/shared/general';
import type { AxiosResponse } from 'axios';
import { isAxiosError } from 'axios';

import type { SmsProviderCode } from '../../constants/sms';
import type { SmsSendRecord } from '../../models/sms/send-record';

import { BaseSmsProvider } from './base';
import { SmsProviderError } from './error';

import type { LeanedSmsProvider } from './';

interface ResponseData {
    accountPoint?: string;
    message?: string;
    raw: string;
    statusCode?: string;
    transactionId?: string;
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

    #deliveryFailure(error: unknown) {
        const responseStatus = isAxiosError(error) ? error.response?.status : undefined;
        const notAccepted = typeof responseStatus === 'number'
          && responseStatus >= 400
          && responseStatus < 500
          && responseStatus !== 408;

        return new SmsProviderError(
            getErrorMessage(error),
            notAccepted ? 'not-accepted' : 'unknown',
            responseStatus === 429,
            { cause: error },
        );
    }

    async getAccountBalance(signal?: AbortSignal) {
        const response = await this.axiosInstance.post(
            '/b2c/mtk/SmQuery',
            {
                password: this.config.password,
                username: this.config.username,
            },
            {
                headers: { 'content-type': 'application/x-www-form-urlencoded' },
                responseType: 'text',
                signal,
                transformRequest: (data: Record<string, string>) => new URLSearchParams(data).toString(),
            },
        );

        const parsedResponse = this.#parseResponse(String(response.data ?? ''));
        const balance = PrecisionNumber.tryFrom(parsedResponse.accountPoint, 6);
        if (!balance) {
            throw new Error(
                parsedResponse.message
                ?? (parsedResponse.statusCode ? apiErrorResponseCodeToMessageMap[parsedResponse.statusCode] : undefined)
                ?? `回應格式錯誤：${parsedResponse.raw}`,
            );
        }

        return balance.toString();
    }

    async sendSms(smsSendRecord: SmsSendRecord, signal?: AbortSignal) {
        if (signal?.aborted) throw new SmsProviderError('Delivery cancelled before SMS call', 'not-accepted', true);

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
                    signal,
                    transformRequest: (data: Record<string, string>) => new URLSearchParams(data).toString(),
                },
            );
        } catch (error) {
            if (!isAxiosError(error) || !error.response) throw this.#deliveryFailure(error);
            else {
                response = error.response;
                responseError = error;
            }
        }

        const parsedResponse = this.#parseResponse(String(response?.data ?? ''));
        if (!parsedResponse.statusCode) {
            if (responseError) throw this.#deliveryFailure(responseError);
            throw new SmsProviderError(`回應格式錯誤：${parsedResponse.raw}`, 'unknown');
        }

        if (parsedResponse.statusCode !== '0' && parsedResponse.statusCode !== '1') {
            throw new SmsProviderError(
                parsedResponse.message
                ?? apiErrorResponseCodeToMessageMap[parsedResponse.statusCode]
                ?? `發送失敗：${parsedResponse.statusCode}`,
                'not-accepted',
                retryableApiErrorResponseCodes.has(parsedResponse.statusCode),
            );
        }

        return { transactionId: parsedResponse.transactionId };
    }
}
