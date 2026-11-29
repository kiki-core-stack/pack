import { SmsProviderCode } from '../constants/sms';
import * as z from '../libs/zod';

export const smsProviderConfigVariants = z.discriminatedMap(
    'code',
    'config',
    {
        [SmsProviderCode.Mitake]: z.object({
            apiUrl: z.url().trim(),
            password: z.string().trim().min(1).regex(/^[a-z0-9]+$/i),
            username: z.string().trim().min(1).regex(/^[a-z0-9]+$/i),
        }),
        [SmsProviderCode.TwSms]: z.object({
            apiUrl: z.url().trim(),
            password: z.string().trim().min(1).regex(/^[a-z0-9]+$/i),
            username: z.string().trim().min(1).regex(/^[a-z0-9]+$/i),
        }),
    } satisfies Readonly<Record<SmsProviderCode, z.ZodType>>,
);
