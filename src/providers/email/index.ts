import { EmailProviderCode } from '../../constants/email';
import { createProviderRegistry } from '../../libs/provider/registry';
import type { EmailProvider } from '../../models/email/provider';

import type { BaseEmailProvider } from './base';
import { EmailSmtpProvider } from './smtp';

export const emailProviders = createProviderRegistry<EmailProvider, BaseEmailProvider<EmailProviderCode>>({ classes: { [EmailProviderCode.Smtp]: EmailSmtpProvider } });
