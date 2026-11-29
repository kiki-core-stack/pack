import { randomBytes } from 'node:crypto';

import { cryptoSha256 } from '@kikiutils/shared/crypto-hash';

import { encodeBase32 } from './_internals/crypto';

// Constants
const recoveryCodeCount = 10;

// Functions

/**
 * 回傳的明文只顯示一次；資料庫只存 `hashAuthRecoveryCode` 的結果。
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
