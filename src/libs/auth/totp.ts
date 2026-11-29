import { Buffer } from 'node:buffer';
import {
    createHmac,
    randomBytes,
} from 'node:crypto';

import { EnhancedDate } from '@kikiutils/shared/classes/enhanced-date';
import { timingSafeEqualStrings } from '@kikiutils/shared/crypto-hash';

import {
    decodeBase32,
    encodeBase32,
} from './_internals/crypto';

const totpDigits = 6;
const totpPeriodSeconds = 30;

export function generateAuthTotpSecret() {
    return encodeBase32(randomBytes(20));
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
    const currentStep = Math.floor(now.getUnixTime() / totpPeriodSeconds);
    let matchedStep: number | undefined;
    // Compare both time steps so the response time does not reveal which step matched.
    for (const step of [
        currentStep,
        currentStep - 1,
    ]) {
        if (timingSafeEqualStrings(generateTotpCode(secretBuffer, step), code)) matchedStep ??= step;
    }

    return matchedStep;
}
