import { cryptoSha256 } from '@kikiutils/shared/crypto-hash';

import { generateRandomBase32 } from './_internals/crypto';

const recoveryCodeCount = 10;

/**
 * The returned plaintext is shown only once; the database stores only the result of `hashAuthRecoveryCode`.
 */
export function generateAuthRecoveryCodes() {
    const codes = generateRandomBase32(recoveryCodeCount * 16).match(/.{16}/g)!;
    return codes.map((code) => code.match(/.{4}/g)!.join('-'));
}

export function hashAuthRecoveryCode(code: string) {
    return cryptoSha256(code.replaceAll(/[\s-]/g, '').toUpperCase());
}
