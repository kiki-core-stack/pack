import type { GetLeanResultType } from 'mongoose';

import { EmailProviderCode } from '../../constants/email';
import { createProviderRegistry } from '../../libs/provider/registry';
import type {
    EmailProvider,
    EmailProviderDocument,
} from '../../models/email/provider';

import type { BaseEmailProvider } from './base';
import { EmailSmtpProvider } from './smtp';

export type LeanedEmailProvider = GetLeanResultType<EmailProvider, EmailProviderDocument, 'findOne'>;

export const emailProviders = createProviderRegistry<LeanedEmailProvider, BaseEmailProvider<EmailProviderCode>>({ classes: { [EmailProviderCode.Smtp]: EmailSmtpProvider } });
