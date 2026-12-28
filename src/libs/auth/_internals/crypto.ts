import { Buffer } from 'node:buffer';
import { randomBytes } from 'node:crypto';

import { customRandom } from 'nanoid';

import { createSecretEncryption } from '../../secret-encryption';

// Constants/Variables
export const authSecretEncryption = createSecretEncryption({
    envName: 'AUTH_SECRET_ENCRYPTION_KEYS',
    keyDerivationInfo: 'kcs:auth:secret-encryption',
});

const base32Alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

// Functions

// Draw per issuance so a pool of future TOTP secrets and recovery codes is never retained.
export const generateRandomBase32 = customRandom(base32Alphabet, 32, randomBytes);

export function decodeBase32(value: string) {
    let bits = 0;
    let bitCount = 0;
    const encoded = value.replace(/=+$/, '').toUpperCase();
    const bytes = Buffer.alloc(Math.floor(encoded.length * 5 / 8));
    let offset = 0;
    for (const char of encoded) {
        const index = base32Alphabet.indexOf(char);
        if (index === -1) throw new Error('Invalid base32 value');
        bits = bits << 5 | index;
        bitCount += 5;
        if (bitCount >= 8) {
            bitCount -= 8;
            bytes[offset++] = bits >>> bitCount & 0xFF;
        }
    }

    return bytes;
}

export function generateRandomToken(byteLength = 32) {
    return randomBytes(byteLength).toString('base64url');
}
