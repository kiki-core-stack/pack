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

interface GetBalanceResponseData {
    code?: string;
    point?: number | string;
}

interface SendSmsResponseData {
    code?: string;
    msgid?: number | string;
}

const apiErrorResponseCodeToMessageMap: Readonly<Record<string, string>> = {
    '00001': '狀態尚未回復',
    '00010': '帳號或密碼格式錯誤',
    '00011': '帳號錯誤',
    '00012': '密碼錯誤',
    '00020': '通數不足',
    '00030': 'IP 無使用權限',
    '00031': '限制發送國際門號',
    '00040': '帳號已停用',
    '00041': 'API 未啟用(請登入平台後至帳號設定內的 API 設定中啟用)',
    '00050': 'sendtime 格式錯誤',
    '00060': 'expirytime 格式錯誤',
    '00100': '手機號碼格式錯誤',
    '00110': '沒有簡訊內容',
    '00120': '長簡訊不支援國際門號',
    '00130': '簡訊內容超過長度',
    '00140': 'drurl 格式錯誤',
    '00150': 'sendtime 預約的時間已經超過',
    '00170': 'drurl 帶入的網址無法連線(http code 必須為 200)',
    '00180': '簡訊內容帶有 Emoji 圖形',
    '00300': '找不到 msgid',
    '00310': '預約尚未送出',
    '00400': '找不到 snumber 辨識碼',
    '00410': '沒有任何 mo 資料',
    '00420': 'smsQuery 指定查詢的格式錯誤',
    '00430': 'moQuery 指定查詢的格式錯誤',
    '99998': '資料處理異常，請重新發送',
    '99999': '系統錯誤，請通知系統廠商',
};

const retryableApiErrorResponseCodes = new Set([
    '00001',
    '99998',
    '99999',
]);

export class SmsTwSmsProvider extends BaseSmsProvider<SmsProviderCode.TwSms> {
    constructor(provider: LeanedSmsProvider) {
        super(provider);
    }

    override async getAccountBalance(signal?: AbortSignal) {
        let response: AxiosResponse<GetBalanceResponseData | undefined>;
        try {
            response = await this.axiosInstance.post<GetBalanceResponseData | undefined>(
                '/json/sms_query.php',
                {},
                {
                    params: {
                        checkpoint: 'Y',
                        password: this.config.password,
                        username: this.config.username,
                    },
                    ...signal ? { signal } : {},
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

        const responseCode = response.data?.code;
        if (responseCode !== '00000') {
            throw new ProviderError(
                responseCode
                    ? apiErrorResponseCodeToMessageMap[responseCode] ?? `查詢失敗：${responseCode}`
                    : '回應格式錯誤',
                { outcome: 'not-accepted' },
            );
        }

        const balance = PrecisionNumber.tryFrom(response.data?.point, 6);
        if (!balance) throw new ProviderError('回應格式錯誤', { outcome: 'not-accepted' });
        return balance.toString();
    }

    override async send(smsSendRecord: SmsSendRecord, signal?: AbortSignal) {
        if (signal?.aborted) {
            throw new ProviderError(
                'Delivery cancelled before SMS call',
                {
                    outcome: 'not-accepted',
                    retryable: true,
                },
            );
        }

        let response: AxiosResponse<SendSmsResponseData | undefined> | undefined;
        let responseError: unknown;
        try {
            response = await this.axiosInstance.post<SendSmsResponseData | undefined>(
                '/json/sms_send.php',
                {},
                {
                    params: {
                        message: smsSendRecord.content,
                        mobile: smsSendRecord.to.replace(/^\+/, ''),
                        password: this.config.password,
                        username: this.config.username,
                    },
                    ...signal ? { signal } : {},
                },
            );
        } catch (error) {
            if (!isAxiosError<SendSmsResponseData | undefined>(error) || !error.response) throw createProviderErrorFromHttpError(error);
            else {
                response = error.response;
                responseError = error;
            }
        }

        const responseCode = response?.data?.code;
        if (!responseCode) {
            if (responseError) throw createProviderErrorFromHttpError(responseError);
            throw new ProviderError('回應格式錯誤', { outcome: 'unknown' });
        }

        if (responseCode !== '00000') {
            throw new ProviderError(
                apiErrorResponseCodeToMessageMap[responseCode] ?? `發送失敗：${responseCode}`,
                {
                    outcome: 'not-accepted',
                    retryable: retryableApiErrorResponseCodes.has(responseCode),
                },
            );
        }

        const transactionId = response?.data?.msgid?.toString();
        return transactionId === undefined ? {} : { transactionId };
    }
}
