import { createTransport } from 'nodemailer';
import type { Mail } from 'nodemailer';
import type { SMTPError } from 'nodemailer/lib/smtp-connection';
import type * as SMTPTransport from 'nodemailer/lib/smtp-transport';

import type { EmailProviderCode } from '../../constants/email';
import { assertDeliveryNotCancelled } from '../../libs/provider/delivery';
import { ProviderError } from '../../libs/provider/errors/provider-error';
import type { EmailProvider } from '../../models/email/provider';
import type { EmailSendRecord } from '../../models/email/send-record';

import { BaseEmailProvider } from './base';

export class EmailSmtpProvider extends BaseEmailProvider<EmailProviderCode.Smtp> {
    readonly #transport: Mail<SMTPTransport.SMTPSentMessageInfo>;

    constructor(provider: EmailProvider) {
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
            proxy: this.apiProxyUrl,
            requireTLS: this.config.tls.required,
            secure: this.config.secure,
            socketTimeout: 60000,
            tls: { rejectUnauthorized: this.config.tls.rejectUnauthorized },
        });
    }

    close() {
        this.#transport.close();
    }

    async send(sendRecord: EmailSendRecord, signal?: AbortSignal) {
        assertDeliveryNotCancelled(signal);
        // Once started, await the real SMTP outcome even if the queue lock is lost.
        // Do not close the transport early to simulate cancellation.
        const result = await this.#transport
            .sendMail({
                bcc: sendRecord.to,
                from: sendRecord.from,
                html: sendRecord.content,
                subject: sendRecord.subject,
            })
            .catch((error: unknown) => {
                throw createProviderErrorFromSmtpError(error as SMTPError);
            });

        return { transactionId: result.messageId };
    }
}

/**
 * `not-accepted` only on proof: an explicit rejection, or a failure before the message is sent. Nodemailer reports
 * mid-transaction socket failures as CONN too, so any other timeout or disconnect remains `unknown`.
 *
 * Accepted limitation: rare failures before sending that carry no such proof (e.g. an invalid TLS certificate or an
 * unresponsive proxy) are `unknown` as well, so they are not retried.
 */
function createProviderErrorFromSmtpError(error: SMTPError) {
    const {
        code,
        command = '',
        message,
        originalCode,
        responseCode = 0,
        syscall,
        timeoutType,
    } = error;

    const negativeReply = responseCode >= 400;
    const rejected =
        negativeReply
        && (
            [
                'DATA',
                'MAIL FROM',
                'RCPT TO',
            ].includes(command)
            // A rejected greeting is reported as CONN; only its message differs from mid-transaction failures.
            || message.startsWith('Invalid greeting.')
        );

    const connectionFailed =
        code === 'EDNS'
        || code === 'EPROXY'
        // Every address of the host failed to connect; has neither a syscall nor a message.
        || error instanceof AggregateError
        || syscall === 'connect'
        // The other timeout types end before the message is sent.
        || (timeoutType !== undefined && timeoutType !== 'SOCKET_TIMEOUT');

    const notAccepted =
        rejected
        || connectionFailed
        || code === 'EAUTH'
        || code === 'ETLS'
        // Invalid envelope, found before MAIL FROM.
        || (code === 'EENVELOPE' && command === 'API');

    return new ProviderError(
        message || originalCode || 'SMTP delivery failed',
        {
            cause: error,
            outcome: notAccepted ? 'not-accepted' : 'unknown',
            retryable: notAccepted && (negativeReply ? responseCode < 500 : connectionFailed),
        },
    );
}
