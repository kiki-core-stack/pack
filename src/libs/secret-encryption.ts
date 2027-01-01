import { Buffer } from 'node:buffer';
import {
    createCipheriv,
    createDecipheriv,
    hkdfSync,
    randomBytes,
} from 'node:crypto';

import type {
    Arrayable,
    MergeExclusive,
} from 'type-fest';

type SecretEncryptionOptions = MergeExclusive<
    {
        /**
         * Environment variable holding comma-separated keys; the first encrypts, the rest only decrypt.
         */
        envName: string;
    },
    {
        /**
         * One key, an array, or a comma-separated string; the first encrypts, the rest only decrypt.
         */
        keys: Arrayable<string>;
    }
> & {
    /**
     * Must be unique per purpose: it keeps instances sharing keys from decrypting each other's ciphertext. Changing it
     * makes existing ciphertext undecryptable.
     */
    keyDerivationInfo: string;
};

interface SecretEncryptionKey {
    id: string;
    key: Buffer;
}

// Constants/Variables
const authTagLength = 16;
const ciphertextVersion = 'v1';
const minKeyByteLength = 32;

// Functions

/**
 * With `envName`, keys are read on first use, so importing a module that holds an instance does not require the
 * environment variable; call `assertKeys` at startup to fail on a misconfiguration there. With `keys`, invalid keys
 * throw here.
 */
export function createSecretEncryption(options: SecretEncryptionOptions) {
    const { keyDerivationInfo } = options;
    const keysName = options.envName ?? keyDerivationInfo;
    let cachedKeys: SecretEncryptionKey[] | undefined;

    function getKeys() {
        if (cachedKeys) return cachedKeys;
        const keys = [options.keys ?? process.env[options.envName] ?? '']
            .flat()
            .flatMap((value) => value.split(','))
            .map((key) => key.trim())
            .filter(Boolean)
            .map((key) => {
                const secret = Buffer.from(key);
                if (secret.length < minKeyByteLength) {
                    throw new Error(`Each key of ${keysName} must be at least ${minKeyByteLength} bytes`);
                }

                const derive = (info: string, length: number) => Buffer.from(
                    hkdfSync('sha256', secret, Buffer.alloc(0), info, length),
                );

                return {
                    id: derive(`${keyDerivationInfo}:key-id`, 6).toString('base64url'),
                    key: derive(keyDerivationInfo, 32),
                };
            });

        if (!keys.length) throw new Error(`${keysName} requires at least one key`);
        cachedKeys = keys;
        return keys;
    }

    if (options.keys !== undefined) getKeys();
    return {
        assertKeys() {
            getKeys();
        },

        /**
         * Returns undefined when the ciphertext cannot be decrypted.
         * `outdated` means it was not encrypted with the first key; the caller should store a fresh `encrypt` result.
         */
        decrypt(ciphertext: string, context: string) {
            const [
                version,
                keyId,
                iv,
                authTag,
                data,
                extra,
            ] = ciphertext.split('.', 6);

            if (version !== ciphertextVersion || !keyId || !iv || !authTag || !data || extra !== undefined) return;
            const keys = getKeys();
            const key = keys.find((key) => key.id === keyId);
            if (!key) return;

            try {
                const decipher = createDecipheriv(
                    'aes-256-gcm',
                    key.key,
                    Buffer.from(iv, 'base64url'),
                    { authTagLength },
                );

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
                // Not authentic: tampered content or a different `context`.
            }
        },

        /**
         * `context` binds the ciphertext to its purpose and owner (e.g. `totp:<realm>:<principalId>`); `decrypt` needs
         * the same value.
         */
        encrypt(value: string, context: string) {
            const key = getKeys()[0]!;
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
        },
    };
}
