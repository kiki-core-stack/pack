import { randomBytes } from 'node:crypto';

import { cryptoSha256 } from '@kikiutils/shared/crypto-hash';

import { encodeBase32 } from './_internals/crypto';

const recoveryCodeCount = 10;

/**
 * The returned plaintext is shown only once; the database stores only the result of `hashAuthRecoveryCode`.
 */
export function generateAuthRecoveryCodes() {
    return Array.from(
        { length: recoveryCodeCount },
        () => encodeBase32(randomBytes(10)).match(/.{4}/g)!.join('-'),
    );
}

export function hashAuthRecoveryCode(code: string) {
    return cryptoSha256(code.replaceAll(/[\s-]/g, '').toUpperCase());
}
