import { Buffer } from 'node:buffer';
import { createHmac } from 'node:crypto';

import { EnhancedDate } from '@kikiutils/shared/classes/enhanced-date';
import { timingSafeEqualStrings } from '@kikiutils/shared/crypto-hash';

import {
    decodeBase32,
    generateRandomBase32,
} from './_internals/crypto';

const totpDigits = 6;
const totpPeriodSeconds = 30;

export function generateAuthTotpSecret() {
    return generateRandomBase32();
}

/**
 * HOTP per RFC 4226, using the time step as the counter.
 */
function generateTotpCode(secret: Buffer, step: number) {
    const counter = Buffer.alloc(8);
    counter.writeBigUInt64BE(BigInt(step));
    const digest = createHmac('sha1', secret).update(counter).digest();
    const offset = digest.at(-1)! & 0x0F;
    const binary = digest.readUInt32BE(offset) & 0x7FFFFFFF;
    return (binary % 10 ** totpDigits).toString().padStart(totpDigits, '0');
}

export function toAuthTotpUri(secret: string, issuer: string, accountName: string) {
    const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(accountName)}`;
    const params = new URLSearchParams({
        algorithm: 'SHA1',
        digits: totpDigits.toString(),
        issuer,
        period: totpPeriodSeconds.toString(),
        secret,
    });

    return `otpauth://totp/${label}?${params}`;
}

/**
 * Verifies a TOTP (RFC 6238): accepts only the current and previous time steps. Returns the matched time step so the
 * caller can block replays; returns undefined when verification fails.
 */
export function verifyAuthTotpCode(secret: string, code: string, now = new EnhancedDate()) {
    if (!/^\d{6}$/.test(code)) return;
    const secretBuffer = decodeBase32(secret);
    try {
        const currentStep = Math.floor(now.getUnixTime() / totpPeriodSeconds);
        // Always compute both comparisons, including when the current code matches.
        const current = timingSafeEqualStrings(generateTotpCode(secretBuffer, currentStep), code);
        const previous = timingSafeEqualStrings(generateTotpCode(secretBuffer, currentStep - 1), code);
        if (current) return currentStep;
        if (previous) return currentStep - 1;
    } finally {
        secretBuffer.fill(0);
    }
}
