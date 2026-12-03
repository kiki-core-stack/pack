import { EnhancedDate } from '@kikiutils/shared/classes/enhanced-date';
import type { AuthenticationResponseJSON } from '@simplewebauthn/server';

import { AuthEventType } from '../../constants/auth';
import { AuthPrincipalSettingModel } from '../../models/auth/principal-setting';
import type { AuthPrincipalSetting } from '../../models/auth/principal-setting';
import type { AuthFactor } from '../../types/auth';
import { verifyPasswordWithArgon2 } from '../password-argon2';

import { verifyAuthCode } from './code';
import { AuthError } from './errors/auth-error';
import { AuthRateLimitError } from './errors/rate-limit-error';
import { recordAuthEvent } from './event';
import { verifyAuthPasskeyAuthentication } from './passkey/server';
import {
    findAuthPrincipalSetting,
    listAuthSecondFactors,
} from './principal-setting';
import {
    clearAuthAttempts,
    consumeAuthPrincipalAttempt,
    recordAuthRateLimitAround,
} from './rate-limit';
import type { AuthRealm } from './realm';
import { hashAuthRecoveryCode } from './recovery-code';
import {
    decryptAuthSecret,
    encryptAuthSecret,
} from './secret-encryption';
import { verifyAuthTotpCode } from './totp';
import type {
    AuthPrincipal,
    AuthRequestInfo,
} from './types';

export type AuthFactorProof =
  | {
      challengeId: string;
      factor: 'passkey';
      response: AuthenticationResponseJSON;
  }
  | {
      code: string;
      factor: 'code';
  }
  | {
      code: string;
      factor: 'recoveryCode' | 'totp';
  }
  | {
      factor: 'password';
      password: string;
  };

// Password, verification code and second factor are counted separately: passing one must not clear the guess count of
// another. Verification codes are counted by `verifyAuthCode` itself.
const proofFactorToAttemptKindMap = {
    passkey: 'secondFactorByPrincipal',
    password: 'currentPasswordByPrincipal',
    recoveryCode: 'secondFactorByPrincipal',
    totp: 'secondFactorByPrincipal',
} as const satisfies Record<Exclude<AuthFactorProof['factor'], 'code'>, string>;

export function hasAuthPassword<P extends AuthPrincipal>(realm: AuthRealm<P>, principal: P) {
    if (realm.hasPassword) return realm.hasPassword(principal);
    return !!realm.verifyPassword || !!(principal as P & { password?: string }).password;
}

export function listAuthVerificationFactors<P extends AuthPrincipal>(
    realm: AuthRealm<P>,
    principal: P,
    setting?: AuthPrincipalSetting,
) {
    const factors: AuthFactor[] = listAuthSecondFactors(realm, setting);
    if (factors.length) return factors;
    if (realm.messenger) factors.push('code');
    if (hasAuthPassword(realm, principal)) factors.push('password');
    return factors;
}

/**
 * Failures beyond the attempt limit were already recorded once when counted, so they are not written again here.
 */
export async function recordAuthFailure(
    realm: Pick<AuthRealm, 'name' | 'onEvent'>,
    type: AuthEventType.LoginFailure | AuthEventType.VerificationFailure,
    principalId: string,
    factor: AuthFactor,
    request: AuthRequestInfo,
    error: unknown,
) {
    if (error instanceof AuthRateLimitError) return;
    await recordAuthEvent(
        realm,
        {
            factor,
            metadata: error instanceof AuthError ? { reason: error.code } : undefined,
            principalId,
            request,
            type,
        },
    );
}

export function toAuthTotpSecretContext(realm: Pick<AuthRealm, 'name'>, principalId: string) {
    return `totp:${realm.name}:${principalId}`;
}

/**
 * Shared by the second login step and high-risk operation verification; returns the factor used on success. Counts per
 * account first, then verifies, and clears the count on success.
 */
export async function verifyAuthFactor<P extends AuthPrincipal>(
    realm: AuthRealm<P>,
    principal: P,
    purpose: 'secondFactor' | 'verification',
    proof: AuthFactorProof,
    request: AuthRequestInfo,
): Promise<AuthFactor> {
    const principalId = principal._id.toString();
    try {
        const attemptKind = proof.factor === 'code' ? undefined : proofFactorToAttemptKindMap[proof.factor];
        if (attemptKind) await consumeAuthPrincipalAttempt(realm, attemptKind, principalId, proof.factor, request);
        const setting = await findAuthPrincipalSetting(realm, principalId);
        const usableFactors: AuthFactor[] = purpose === 'verification'
            ? listAuthVerificationFactors(realm, principal, setting)
            : listAuthSecondFactors(realm, setting);

        const failure = new AuthError(proof.factor === 'password' ? 'incorrectPassword' : 'invalidVerificationCode');
        // Verification codes are counted by `verifyAuthCode`, so verify first and then check availability: an
        // unavailable code is rate limited as well.
        const isCodeValid = proof.factor === 'code' && await recordAuthRateLimitAround(
            realm,
            principalId,
            proof.factor,
            request,
            async () => await verifyAuthCode(realm.name, 'verification', principalId, proof.code),
        );

        if (!usableFactors.includes(proof.factor)) throw failure;
        // When a second factor is listed among the available factors, the account setting must exist.
        switch (proof.factor) {
            case 'code':
                if (!isCodeValid) throw failure;
                break;
            case 'passkey':
                await verifyAuthPasskeyAuthentication(realm, purpose, setting!, proof.challengeId, proof.response);
                break;
            case 'password':
                if (!await verifyAuthPrincipalPassword(realm, principal, proof.password)) throw failure;
                break;
            case 'recoveryCode':
                await verifyRecoveryCode(setting!, proof.code);
                break;
            case 'totp':
                await verifyTotp(realm, setting!, proof.code);
                break;
        }

        if (attemptKind) await clearAuthAttempts(realm.name, attemptKind, principalId);
        return proof.factor;
    } catch (error) {
        await recordAuthFailure(
            realm,
            purpose === 'secondFactor' ? AuthEventType.LoginFailure : AuthEventType.VerificationFailure,
            principalId,
            proof.factor,
            request,
            error,
        );

        throw error;
    }
}

/**
 * Verifies the account's password. When the account has no password, a dummy hash keeps the timing the same, then
 * returns false.
 */
export async function verifyAuthPrincipalPassword<P extends AuthPrincipal>(
    realm: AuthRealm<P>,
    principal: P,
    password: string,
) {
    if (!hasAuthPassword(realm, principal)) return await verifyPasswordWithArgon2(undefined, password);
    if (realm.verifyPassword) return await realm.verifyPassword(principal, password);
    return await (principal as P & { verifyPassword: (password: string) => Promise<boolean> }).verifyPassword(password);
}

// Marked as used only if not yet used; of concurrent uses of the same recovery code, only one passes.
async function verifyRecoveryCode(setting: AuthPrincipalSetting, code: string) {
    const updateResult = await AuthPrincipalSettingModel.updateOne(
        {
            _id: setting._id,
            recoveryCodes: {
                $elemMatch: {
                    hash: hashAuthRecoveryCode(code),
                    usedAt: { $exists: false },
                },
            },
        },
        { $set: { 'recoveryCodes.$.usedAt': new EnhancedDate() } },
    );

    if (updateResult.modifiedCount !== 1) throw new AuthError('invalidVerificationCode');
}

async function verifyTotp(realm: Pick<AuthRealm, 'name'>, setting: AuthPrincipalSetting, code: string) {
    const context = toAuthTotpSecretContext(realm, setting.principalId.toString());
    // A missing matching encryption key is treated as unverifiable; the user switches to a passkey or recovery code, or
    // someone with admin permission resets it.
    const secret = setting.totp && decryptAuthSecret(setting.totp.secret, context);
    const step = secret && verifyAuthTotpCode(secret.value, code);
    if (!secret || step === undefined) throw new AuthError('invalidVerificationCode');

    // Update only if the current value is less than the new one: a code from the same or an earlier time step is always
    // rejected, and of concurrent submissions of the same code only one passes.
    // The secret must also still be the one just verified: if it was removed or rebound in the meantime, this
    // verification does not count and the old secret is not written back.
    const updateResult = await AuthPrincipalSettingModel.updateOne(
        {
            '_id': setting._id,
            'totp.lastUsedStep': { $lt: step },
            'totp.secret': setting.totp!.secret,
        },
        {
            $set: {
                'totp.lastUsedStep': step,
                // If the ciphertext was not encrypted with the first key, re-encrypt it with the first key at the same
                // time.
                ...secret.outdated && { 'totp.secret': encryptAuthSecret(secret.value, context) },
            },
        },
    );

    if (updateResult.modifiedCount !== 1) throw new AuthError('invalidVerificationCode');
}
