import type {
    Types,
    UpdateQuery,
} from 'mongoose';
import type { Promisable } from 'type-fest';

import { AuthPrincipalSettingModel } from '../../models/auth/principal-setting';
import type { AuthPrincipalSetting } from '../../models/auth/principal-setting';
import type { AuthSecondFactor } from '../../types/auth';

import { generateRandomToken } from './_internals/crypto';
import type { AuthRealm } from './realm';

export interface AuthPrincipalSettingMutation<Result> {
    result: Result;

    /**
     * The update to write; omitted means nothing needs to be written.
     */
    update?: UpdateQuery<AuthPrincipalSetting>;
}

export interface AuthPrincipalSettingMutationOptions {
    /**
     * Called once before writing when the check passes and a write is needed (account setting or verification
     * challenge), e.g. to consume the credential that verified the identity. Not called when a precondition fails or no
     * write is needed, so the credential is not used up in vain.
     */
    beforeWrite?: () => Promise<void>;
}

const maxMutationAttempts = 5;

export async function deleteAuthPrincipalSetting(realm: Pick<AuthRealm, 'name'>, principalId: string | Types.ObjectId) {
    await AuthPrincipalSettingModel.deleteOne({
        principalId,
        realm: realm.name,
    });
}

/**
 * Reads the account setting; returns undefined when it has not been created yet, which is treated as all defaults.
 */
export async function findAuthPrincipalSetting(realm: Pick<AuthRealm, 'name'>, principalId: string | Types.ObjectId) {
    return await AuthPrincipalSettingModel
        .findOne({
            principalId,
            realm: realm.name,
        })
        .lean<AuthPrincipalSetting>() ?? undefined;
}

/**
 * Reads the account setting and creates it if absent; creation always generates a WebAuthn user handle.
 */
export async function getOrCreateAuthPrincipalSetting(realm: Pick<AuthRealm, 'name'>, principalId: string | Types.ObjectId) {
    return await AuthPrincipalSettingModel
        .findOneAndUpdate(
            {
                principalId,
                realm: realm.name,
            },
            { $setOnInsert: { webauthnUserHandle: generateRandomToken() } },
            {
                returnDocument: 'after',
                upsert: true,
            },
        )
        .lean<AuthPrincipalSetting>();
}

/**
 * Whether the account has bound a second factor usable on its own (passkey or TOTP); recovery codes are only a fallback
 * for them.
 */
export function hasAuthSecondFactor(realm: Pick<AuthRealm, 'webauthn'>, setting?: AuthPrincipalSetting) {
    return !!setting && (!!setting.totp || (!!realm.webauthn && setting.passkeys.length > 0));
}

export async function isAuthTwoFactorRequired(realm: Pick<AuthRealm, 'getConfig'>, setting?: AuthPrincipalSetting) {
    return (await realm.getConfig()).twoFactorRequired || !!setting?.twoFactorEnforced || !!setting?.twoFactorEnabled;
}

export function listAuthSecondFactors(realm: Pick<AuthRealm, 'webauthn'>, setting?: AuthPrincipalSetting) {
    const factors: AuthSecondFactor[] = [];
    if (!setting || !hasAuthSecondFactor(realm, setting)) return factors;
    if (realm.webauthn && setting.passkeys.length) factors.push('passkey');
    if (setting.totp) factors.push('totp');
    if (setting.recoveryCodes.some((recoveryCode) => !recoveryCode.usedAt)) factors.push('recoveryCode');
    return factors;
}

/**
 * The only entry point for changing which factors exist and whether they are enabled or enforced: reads the setting,
 * lets `mutate` decide the update from what was read, then writes conditioned on `revision`; if another request changed
 * the setting in the meantime, it re-decides with the latest setting. Therefore preconditions inside `mutate` (e.g.
 * "the last second factor cannot be removed") still hold under concurrent requests. `mutate` may throw to abort.
 *
 * Atomic updates during login (TOTP time step, recovery code use, passkey counter) do not affect the above decision and
 * do not go through here.
 */
export async function mutateAuthPrincipalSetting<Result>(
    realm: Pick<AuthRealm, 'name'>,
    principalId: string | Types.ObjectId,
    mutate: (setting: AuthPrincipalSetting) => Promisable<AuthPrincipalSettingMutation<Result>>,
    { beforeWrite }: AuthPrincipalSettingMutationOptions = {},
) {
    let beforeWriteCalled = false;
    for (let attempt = 0; attempt < maxMutationAttempts; attempt++) {
        const setting = await getOrCreateAuthPrincipalSetting(realm, principalId);
        const { result, update } = await mutate(setting);
        if (!update) return result;
        if (!beforeWriteCalled) {
            beforeWriteCalled = true;
            await beforeWrite?.();
        }

        const updateResult = await AuthPrincipalSettingModel.updateOne(
            {
                _id: setting._id,
                revision: setting.revision,
            },
            {
                ...update,
                $inc: { revision: 1 },
            },
        );

        if (updateResult.modifiedCount === 1) return result;
    }

    throw new Error('Auth principal setting kept changing while being updated');
}
