import { createTransport } from 'nodemailer';
import type { Mail } from 'nodemailer';
import type * as SMTPTransport from 'nodemailer/lib/smtp-transport';

import type { EmailProviderCode } from '../../constants/email';
import { ProviderError } from '../../libs/provider/errors/provider-error';
import type { EmailSendRecord } from '../../models/email/send-record';

import { BaseEmailProvider } from './base';

import type { LeanedEmailProvider } from './';

export class EmailSmtpProvider extends BaseEmailProvider<EmailProviderCode.Smtp> {
    readonly #transport: Mail<SMTPTransport.SMTPSentMessageInfo>;

    constructor(provider: LeanedEmailProvider) {
        super(provider);
        this.#transport = createTransport({
            auth: this.config.username && this.config.password
                ? {
                    pass: this.config.password,
                    user: this.config.username,
                }
                : undefined,
            connectionTimeout: 10000,
            disableFileAccess: true,
            disableUrlAccess: true,
            dnsTimeout: 10000,
            greetingTimeout: 10000,
            host: this.config.host,
            port: this.config.port,
            requireTLS: this.config.tls.required,
            secure: this.config.secure,
            socketTimeout: 60000,
            tls: { rejectUnauthorized: this.config.tls.rejectUnauthorized },
        });
    }

    #deliveryFailure(error: unknown) {
        const details = error instanceof Error
            ? error as Error & { code?: string; command?: string; responseCode?: number }
            : undefined;

        const code = details?.code;
        const responseCode = details?.responseCode;
        const negativeReply = typeof responseCode === 'number' && responseCode >= 400 && responseCode < 600;
        const rejectedSend =
            negativeReply
            && [
                'DATA',
                'MAIL FROM',
                'RCPT TO',
            ].includes(details?.command ?? '');

        // Nodemailer also reports mid-transaction socket failures as CONN.
        // Without explicit rejection evidence, timeout/disconnect remains unknown.
        const beforeDelivery =
            code === 'EDNS'
            || code === 'EAUTH'
            || code === 'ETLS'
            || code === 'EREQUIRETLS';

        const invalidEnvelope = code === 'EENVELOPE' && details?.command === 'API';
        const notAccepted = rejectedSend || beforeDelivery || invalidEnvelope;

        return new ProviderError(
            details?.message ?? String(error),
            {
                cause: error,
                outcome: notAccepted ? 'not-accepted' : 'unknown',
                retryable: notAccepted && !invalidEnvelope && (negativeReply ? responseCode < 500 : code === 'EDNS'),
            },
        );
    }

    close() {
        this.#transport.close();
    }

    async send(sendRecord: EmailSendRecord, signal?: AbortSignal) {
        if (signal?.aborted) {
            throw new ProviderError(
                'Delivery cancelled before SMTP call',
                {
                    outcome: 'not-accepted',
                    retryable: true,
                },
            );
        }

        try {
            // Once started, await the real SMTP outcome even if the queue lock is lost.
            // Do not close the transport early to simulate cancellation.
            const result = await this.#transport.sendMail({
                bcc: sendRecord.to,
                from: sendRecord.from,
                html: sendRecord.content,
                subject: sendRecord.subject,
            });

            if (!result.accepted.length) {
                throw new ProviderError('SMTP returned no confirmed recipient acceptance', { outcome: 'unknown' });
            }

            return { transactionId: result.messageId };
        } catch (error) {
            throw error instanceof ProviderError ? error : this.#deliveryFailure(error);
        }
    }
}
