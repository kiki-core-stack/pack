import { EnhancedDate } from '@kikiutils/shared/classes/enhanced-date';
import type { RegistrationResponseJSON } from '@simplewebauthn/server';
import type { UpdateQuery } from 'mongoose';

import { AuthEventType } from '../../constants/auth';
import { AuthPrincipalSettingModel } from '../../models/auth/principal-setting';
import type { AuthPrincipalSetting } from '../../models/auth/principal-setting';
import type { AuthSecurityOverviewData } from '../../types/data/auth';

import { authSecretEncryption } from './_internals/crypto';
import {
    createAuthChallenge,
    deleteAuthChallenge,
    getAuthChallenge,
} from './challenge';
import { AuthError } from './errors/auth-error';
import { recordAuthEvent } from './event';
import {
    hasAuthPassword,
    toAuthTotpSecretContext,
} from './factor';
import {
    maxAuthPasskeysPerPrincipal,
    verifyAuthPasskeyRegistration,
} from './passkey/server';
import { isAuthCurrentPasswordRequired } from './password';
import {
    findAuthPrincipalSetting,
    hasAuthSecondFactor,
    mutateAuthPrincipalSetting,
} from './principal-setting';
import type { AuthPrincipalSettingMutationOptions } from './principal-setting';
import {
    clearAuthAttempts,
    consumeAuthPrincipalAttempt,
} from './rate-limit';
import type { AuthRealm } from './realm';
import {
    generateAuthRecoveryCodes,
    hashAuthRecoveryCode,
} from './recovery-code';
import { revokeAllAuthSessionsAround } from './session';
import {
    generateAuthTotpSecret,
    toAuthTotpUri,
    verifyAuthTotpCode,
} from './totp';
import type {
    AuthOperationContext,
    AuthPrincipal,
    AuthSession,
} from './types';

interface TotpSetupChallenge {
    principalId: string;

    /**
     * Encrypted secret pending confirmation.
     */
    secret: string;

    /**
     * Session that started the binding; only it can complete the binding.
     */
    sessionId: string;
}

/**
 * Confirms TOTP binding: writes to the account setting only after one verification code is entered, and records that
 * time step. Returns the newly generated recovery codes when binding the first second factor.
 */
export async function confirmAuthTotpSetup(
    realm: Pick<AuthRealm, 'getConfig' | 'name' | 'onEvent' | 'webauthn'>,
    session: AuthSession,
    challengeId: string,
    code: string,
    context: AuthOperationContext,
) {
    const { principalId } = session;
    const challenge = await getAuthChallenge<TotpSetupChallenge>(realm.name, 'totpSetup', challengeId);
    if (!challenge || challenge.principalId !== principalId || challenge.sessionId !== session.id) {
        throw new AuthError('challengeExpired');
    }

    await consumeAuthPrincipalAttempt(realm, 'totpSetupByPrincipal', principalId, 'totp', context.request);
    const secretContext = toAuthTotpSecretContext(realm, principalId);
    const secret = authSecretEncryption.decrypt(challenge.secret, secretContext);
    const step = secret && verifyAuthTotpCode(secret.value, code);
    if (!secret || step === undefined) throw new AuthError('invalidVerificationCode');
    await clearAuthAttempts(realm.name, 'totpSetupByPrincipal', principalId);
    if (!await deleteAuthChallenge(realm.name, 'totpSetup', challengeId)) throw new AuthError('challengeExpired');
    const { twoFactorRequired } = await realm.getConfig();
    const recoveryCodes = await mutateAuthPrincipalSetting(
        realm,
        principalId,
        (setting) => {
            if (setting.totp) throw new AuthError('totpAlreadyConfigured');
            return toSecondFactorAdditionMutation(
                realm,
                setting,
                {
                    $set: {
                        totp: {
                            confirmedAt: new EnhancedDate(),
                            lastUsedStep: step,
                            secret: secret.outdated ? authSecretEncryption.encrypt(secret.value, secretContext) : challenge.secret,
                        },
                    },
                },
                twoFactorRequired,
                session.restricted,
            );
        },
    );

    await recordAuthEvent(
        realm,
        {
            ...context,
            principalId,
            type: AuthEventType.TotpAdded,
        },
    );

    return { recoveryCodes };
}

export async function getAuthSecurityOverview<P extends AuthPrincipal>(
    realm: AuthRealm<P>,
    principalId: string,
    options: { forSelf?: boolean } = {},
): Promise<AuthSecurityOverviewData> {
    const [
        config,
        principal,
        setting,
    ] = await Promise.all([
        realm.getConfig(),
        realm.findPrincipalById(principalId),
        findAuthPrincipalSetting(realm, principalId),
    ]);

    return {
        hasPassword: !!principal && hasAuthPassword(realm, principal),
        passkeys: (setting?.passkeys ?? []).map((passkey) => ({
            createdAt: passkey.createdAt.toISOString(),
            deviceType: passkey.deviceType,
            id: passkey.credentialId,
            ...passkey.lastUsedAt ? { lastUsedAt: passkey.lastUsedAt.toISOString() } : {},
            name: passkey.name,
        })),
        passwordChangeRequiresCurrentPassword: !!principal && isAuthCurrentPasswordRequired(realm, principal),
        qrCodeLoginEnabled: config.qrCodeLoginEnabled,
        recoveryCodesRemaining: setting?.recoveryCodes.filter((recoveryCode) => !recoveryCode.usedAt).length ?? 0,
        ...setting?.totp ? { totpConfirmedAt: setting.totp.confirmedAt.toISOString() } : {},
        twoFactor: {
            enabled: !!setting?.twoFactorEnabled,
            enforced: !!setting?.twoFactorEnforced,
            required: config.twoFactorRequired,
        },
        ...realm.webauthn
            ? {
                webauthn: {
                    rpId: realm.webauthn.rpId,
                    ...options.forSelf && setting?.webauthnUserHandle !== undefined
                        ? { userHandle: setting.webauthnUserHandle }
                        : {},
                },
            }
            : {},
    };
}

/**
 * Regenerates recovery codes, invalidating all old ones; returns the plaintext (shown only once).
 */
export async function regenerateAuthRecoveryCodes(
    realm: Pick<AuthRealm, 'name' | 'onEvent' | 'webauthn'>,
    principalId: string,
    context: AuthOperationContext,
    options?: AuthPrincipalSettingMutationOptions,
) {
    const recoveryCodes = await mutateAuthPrincipalSetting(
        realm,
        principalId,
        (setting) => {
            if (!hasAuthSecondFactor(realm, setting)) throw new AuthError('secondFactorNotConfigured');
            const recoveryCodes = generateAuthRecoveryCodes();
            return {
                result: recoveryCodes,
                update: { $set: { recoveryCodes: toStoredRecoveryCodes(recoveryCodes) } },
            };
        },
        options,
    );

    await recordAuthEvent(
        realm,
        {
            ...context,
            principalId,
            type: AuthEventType.RecoveryCodesRegenerated,
        },
    );

    return recoveryCodes;
}

/**
 * Binds a passkey. Returns the newly generated recovery codes when binding the first second factor.
 */
export async function registerAuthPasskey(
    realm: Pick<AuthRealm, 'getConfig' | 'name' | 'onEvent' | 'origin' | 'webauthn'>,
    session: AuthSession,
    challengeId: string,
    response: RegistrationResponseJSON,
    name: string,
    context: AuthOperationContext,
) {
    const { principalId } = session;
    const passkey = await verifyAuthPasskeyRegistration(realm, principalId, session.id, challengeId, response, name);
    const { twoFactorRequired } = await realm.getConfig();
    const recoveryCodes = await mutateAuthPrincipalSetting(
        realm,
        principalId,
        (setting) => {
            if (setting.passkeys.length >= maxAuthPasskeysPerPrincipal) throw new AuthError('passkeyLimitReached');
            if (setting.passkeys.some(({ credentialId }) => credentialId === passkey.credentialId)) {
                throw new AuthError('passkeyVerificationFailed');
            }

            return toSecondFactorAdditionMutation(
                realm,
                setting,
                { $push: { passkeys: passkey } },
                twoFactorRequired,
                session.restricted,
            );
        },
    );

    await recordAuthEvent(
        realm,
        {
            ...context,
            metadata: { name: passkey.name },
            principalId,
            type: AuthEventType.PasskeyAdded,
        },
    );

    return { recoveryCodes };
}

export async function removeAuthPasskey(
    realm: Pick<AuthRealm, 'getConfig' | 'name' | 'onEvent' | 'webauthn'>,
    principalId: string,
    credentialId: string,
    context: AuthOperationContext,
    options?: AuthPrincipalSettingMutationOptions,
) {
    const passkey = await removeSecondFactor(
        realm,
        principalId,
        (setting) => setting.passkeys.find((passkey) => passkey.credentialId === credentialId),
        (setting) => !!setting.totp || (!!realm.webauthn && setting.passkeys.some((passkey) => passkey.credentialId !== credentialId)),
        { $pull: { passkeys: { credentialId } } },
        options,
    );

    if (!passkey) return false;
    await recordAuthEvent(
        realm,
        {
            ...context,
            metadata: { name: passkey.name },
            principalId,
            type: AuthEventType.PasskeyRemoved,
        },
    );

    return true;
}

export async function removeAuthTotp(
    realm: Pick<AuthRealm, 'getConfig' | 'name' | 'onEvent' | 'webauthn'>,
    principalId: string,
    context: AuthOperationContext,
    options?: AuthPrincipalSettingMutationOptions,
) {
    const totp = await removeSecondFactor(
        realm,
        principalId,
        (setting) => setting.totp,
        (setting) => !!realm.webauthn && setting.passkeys.length > 0,
        { $unset: { totp: 1 } },
        options,
    );

    if (!totp) return false;
    await recordAuthEvent(
        realm,
        {
            ...context,
            principalId,
            type: AuthEventType.TotpRemoved,
        },
    );

    return true;
}

/**
 * Removes a second factor and returns the removed factor; returns undefined if it does not exist. An account still
 * enforced to use two-factor cannot remove its last second factor; for other accounts, removing the last one
 * automatically disables two-factor and invalidates the recovery codes.
 */
async function removeSecondFactor<Factor>(
    realm: Pick<AuthRealm, 'getConfig' | 'name'>,
    principalId: string,
    findFactor: (setting: AuthPrincipalSetting) => Factor | undefined,
    hasOtherFactor: (setting: AuthPrincipalSetting) => boolean,
    update: UpdateQuery<AuthPrincipalSetting>,
    options?: AuthPrincipalSettingMutationOptions,
) {
    const { twoFactorRequired } = await realm.getConfig();
    return await mutateAuthPrincipalSetting(
        realm,
        principalId,
        (setting) => {
            const factor = findFactor(setting);
            if (!factor) return { result: undefined };
            const removesLastSecondFactor = !hasOtherFactor(setting);
            if (removesLastSecondFactor && (twoFactorRequired || setting.twoFactorEnforced)) {
                throw new AuthError('twoFactorEnforced');
            }

            return {
                result: factor,
                update: {
                    ...update,
                    ...removesLastSecondFactor && {
                        $set: {
                            recoveryCodes: [],
                            twoFactorEnabled: false,
                        },
                    },
                },
            };
        },
        options,
    );
}

/**
 * Renames a passkey. The name does not affect the decision of which factors exist, so it updates atomically directly
 * without going through `mutateAuthPrincipalSetting`.
 */
export async function renameAuthPasskey(
    realm: Pick<AuthRealm, 'name'>,
    principalId: string,
    credentialId: string,
    name: string,
) {
    const updateResult = await AuthPrincipalSettingModel.updateOne(
        {
            'passkeys.credentialId': credentialId,
            principalId,
            'realm': realm.name,
        },
        { $set: { 'passkeys.$.name': name } },
    );

    return updateResult.matchedCount === 1;
}

/**
 * Resets an account's two-factor: clears TOTP, passkeys and recovery codes and kicks all sessions; for lost devices.
 * If the account is still subject to enforcement, the next login enters a restricted session to rebind.
 *
 * Accepted trade-off: until the owner binds a second factor, anyone knowing the password can bind one first; reset only
 * after confirming the owner's identity.
 */
export async function resetAuthTwoFactor(
    realm: Pick<AuthRealm, 'name' | 'onEvent' | 'onSessionsRevoked'>,
    principalId: string,
    context: AuthOperationContext,
) {
    await revokeAllAuthSessionsAround(
        realm,
        principalId,
        async () => await mutateAuthPrincipalSetting(
            realm,
            principalId,
            () => ({
                result: undefined,
                update: {
                    $set: {
                        passkeys: [],
                        recoveryCodes: [],
                        twoFactorEnabled: false,
                    },
                    $unset: { totp: 1 },
                },
            }),
        ),
    );

    await recordAuthEvent(
        realm,
        {
            ...context,
            principalId,
            type: AuthEventType.TwoFactorReset,
        },
    );
}

export async function setAuthTwoFactorEnabled(
    realm: Pick<AuthRealm, 'getConfig' | 'name' | 'onEvent' | 'webauthn'>,
    principalId: string,
    enabled: boolean,
    context: AuthOperationContext,
    options?: AuthPrincipalSettingMutationOptions,
) {
    const { twoFactorRequired } = await realm.getConfig();
    const changed = await mutateAuthPrincipalSetting(
        realm,
        principalId,
        (setting) => {
            if (enabled && !hasAuthSecondFactor(realm, setting)) throw new AuthError('secondFactorNotConfigured');
            if (!enabled && (twoFactorRequired || setting.twoFactorEnforced)) throw new AuthError('twoFactorEnforced');
            if (setting.twoFactorEnabled === enabled) return { result: false };
            return {
                result: true,
                update: { $set: { twoFactorEnabled: enabled } },
            };
        },
        options,
    );

    if (!changed) return;
    await recordAuthEvent(
        realm,
        {
            ...context,
            principalId,
            type: enabled ? AuthEventType.TwoFactorEnabled : AuthEventType.TwoFactorDisabled,
        },
    );
}

/**
 * Sets or unsets "this account is enforced to use two-factor", by someone with admin permission.
 */
export async function setAuthTwoFactorEnforced(
    realm: Pick<AuthRealm, 'name' | 'onEvent' | 'webauthn'>,
    principalId: string,
    enforced: boolean,
    context: AuthOperationContext,
) {
    const changed = await mutateAuthPrincipalSetting(
        realm,
        principalId,
        (setting) => {
            if (setting.twoFactorEnforced === enforced) return { result: false };
            return {
                result: true,
                update: {
                    $set: {
                        // Factors bound during enforcement remain and stay enabled after enforcement is lifted; the owner decides whether to disable them.
                        ...!enforced && hasAuthSecondFactor(realm, setting) && { twoFactorEnabled: true },
                        twoFactorEnforced: enforced,
                    },
                },
            };
        },
    );

    if (!changed) return;
    await recordAuthEvent(
        realm,
        {
            ...context,
            metadata: { enforced },
            principalId,
            type: AuthEventType.TwoFactorEnforcementChanged,
        },
    );
}

/**
 * The secret is held temporarily in the challenge and written to the account setting only after confirmation.
 */
export async function startAuthTotpSetup<P extends AuthPrincipal>(
    realm: AuthRealm<P>,
    principal: P,
    sessionId: string,
    { beforeWrite }: AuthPrincipalSettingMutationOptions = {},
) {
    const principalId = principal._id.toString();
    if ((await findAuthPrincipalSetting(realm, principalId))?.totp) throw new AuthError('totpAlreadyConfigured');
    await beforeWrite?.();
    const secret = generateAuthTotpSecret();
    return {
        challengeId: await createAuthChallenge(
            realm.name,
            'totpSetup',
            {
                principalId,
                secret: authSecretEncryption.encrypt(secret, toAuthTotpSecretContext(realm, principalId)),
                sessionId,
            } satisfies TotpSetupChallenge,
        ),
        secret,
        uri: toAuthTotpUri(secret, realm.displayName, realm.getPrincipalDisplayName(principal)),
    };
}

/**
 * Update for binding a second factor. When the account has no recovery codes yet (binding the first second factor),
 * they are generated as well and the plaintext is returned as the result (shown only once); the result is undefined
 * when recovery codes already exist.
 *
 * When the account is enforced to use two-factor (platform or per account), the owner's own switch is also turned on,
 * so two-factor remains after enforcement is lifted and the owner decides whether to disable it.
 *
 * A restricted session can bind only the account's first second factor: exemption from high-risk verification
 * presupposes "the account has no second factor yet"; once one is bound (e.g. the owner finished setup in another
 * restricted session), the remaining restricted sessions can no longer bind and `sessionInvalid` is thrown.
 * This check and the write go through `mutateAuthPrincipalSetting`, so of concurrent bindings only one succeeds.
 */
function toSecondFactorAdditionMutation(
    realm: Pick<AuthRealm, 'webauthn'>,
    setting: AuthPrincipalSetting,
    update: UpdateQuery<AuthPrincipalSetting>,
    twoFactorRequired: boolean,
    restrictedSession: boolean,
) {
    if (restrictedSession && hasAuthSecondFactor(realm, setting)) throw new AuthError('sessionInvalid');
    const recoveryCodes = setting.recoveryCodes.length ? undefined : generateAuthRecoveryCodes();
    const enablesTwoFactor = !setting.twoFactorEnabled && (twoFactorRequired || setting.twoFactorEnforced);
    return {
        result: recoveryCodes,
        update: recoveryCodes || enablesTwoFactor
            ? {
                ...update,
                $set: {
                    ...update.$set,
                    ...recoveryCodes && { recoveryCodes: toStoredRecoveryCodes(recoveryCodes) },
                    ...enablesTwoFactor && { twoFactorEnabled: true },
                },
            }
            : update,
    };
}

function toStoredRecoveryCodes(recoveryCodes: string[]) {
    return recoveryCodes.map((code) => ({ hash: hashAuthRecoveryCode(code) }));
}
