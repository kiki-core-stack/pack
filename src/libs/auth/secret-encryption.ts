import { Buffer } from 'node:buffer';
import {
    createCipheriv,
    createDecipheriv,
    hkdfSync,
    randomBytes,
} from 'node:crypto';

interface SecretEncryptionKey {
    id: string;
    key: Buffer;
}

const authTagLength = 16;
const ciphertextVersion = 'v1';
const minKeyByteLength = 32;
let secretEncryptionKeys: SecretEncryptionKey[] | undefined;

/**
 * Decrypts the output of `encryptAuthSecret`; returns undefined when the matching key is not found or the content was
 * tampered with.
 * `outdated` being true means the ciphertext was not encrypted with the first key, and the caller should re-encrypt
 * after successful verification.
 */
export function decryptAuthSecret(ciphertext: string, context: string) {
    const [
        version,
        keyId,
        iv,
        authTag,
        data,
        extra,
    ] = ciphertext.split('.', 6);

    if (version !== ciphertextVersion || !keyId || !iv || !authTag || !data || extra !== undefined) return;
    const keys = getAuthSecretEncryptionKeys();
    const key = keys.find((key) => key.id === keyId);
    if (!key) return;

    try {
        const nonce = Buffer.from(iv, 'base64url');
        if (nonce.length !== 12) return;
        const decipher = createDecipheriv('aes-256-gcm', key.key, nonce, { authTagLength });
        decipher.setAAD(Buffer.from(context));
        decipher.setAuthTag(Buffer.from(authTag, 'base64url'));
        return {
            outdated: key !== keys[0],
            value: Buffer.concat([
                decipher.update(Buffer.from(data, 'base64url')),
                decipher.final(),
            ]).toString(),
        };
    } catch {
        // On decryption failure the secret is not returned, consistent with unrecognized ciphertext or a missing key.
    }
}

/**
 * Encrypts a secret to be stored in the database (e.g. a TOTP secret) with AES-256-GCM.
 * `context` binds the ciphertext's purpose and owner (e.g. `totp:<realm>:<principalId>`) and must be the same when
 * decrypting.
 *
 * Ciphertext format: `v1.<keyId>.<iv>.<authTag>.<data>`; the key ID is derived from the key itself, so decryption
 * selects the matching key directly.
 */
export function encryptAuthSecret(value: string, context: string) {
    const key = getAuthSecretEncryptionKeys()[0]!;
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key.key, iv, { authTagLength });
    cipher.setAAD(Buffer.from(context));
    const data = Buffer.concat([
        cipher.update(value),
        cipher.final(),
    ]);

    return [
        ciphertextVersion,
        key.id,
        iv.toString('base64url'),
        cipher.getAuthTag().toString('base64url'),
        data.toString('base64url'),
    ].join('.');
}

/**
 * Environment variable `AUTH_SECRET_ENCRYPTION_KEYS`, in the same format as `COOKIE_SESSION_KEYS`: comma-separated,
 * each item trimmed of leading and trailing whitespace, each an arbitrary string of at least 32 bytes, derived into an
 * AES-256 key with HKDF-SHA256. The first key is used for encryption; the rest only for decryption.
 */
export function getAuthSecretEncryptionKeys() {
    if (secretEncryptionKeys) return secretEncryptionKeys;
    const keys = (process.env.AUTH_SECRET_ENCRYPTION_KEYS ?? '')
        .split(',')
        .map((key) => key.trim())
        .filter(Boolean)
        .map((key) => {
            const secret = Buffer.from(key);
            if (secret.length < minKeyByteLength) {
                throw new Error(`AUTH_SECRET_ENCRYPTION_KEYS entries must be at least ${minKeyByteLength} bytes`);
            }

            const derive = (info: string, length: number) => Buffer.from(
                hkdfSync('sha256', secret, Buffer.alloc(0), info, length),
            );

            return {
                id: derive('kcs:auth:secret-encryption:key-id', 6).toString('base64url'),
                key: derive('kcs:auth:secret-encryption', 32),
            };
        });

    if (!keys.length) throw new Error('AUTH_SECRET_ENCRYPTION_KEYS requires at least one key');
    secretEncryptionKeys = keys;
    return keys;
}
