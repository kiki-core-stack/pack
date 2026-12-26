import { Buffer } from 'node:buffer';

import { EnhancedDate } from '@kikiutils/shared/classes/enhanced-date';
import {
    generateAuthenticationOptions,
    generateRegistrationOptions,
    verifyAuthenticationResponse,
    verifyRegistrationResponse,
} from '@simplewebauthn/server';
import type {
    AuthenticationResponseJSON,
    AuthenticatorTransport,
    RegistrationResponseJSON,
} from '@simplewebauthn/server';
import type { ExcludeStrict } from 'type-fest';

import { AuthPrincipalSettingModel } from '../../../models/auth/principal-setting';
import type {
    AuthPrincipalSetting,
    AuthPrincipalSettingPasskey,
} from '../../../models/auth/principal-setting';
import {
    consumeAuthChallenge,
    createAuthChallenge,
} from '../challenge';
import { AuthError } from '../errors/auth-error';
import { getOrCreateAuthPrincipalSetting } from '../principal-setting';
import type { AuthPrincipalSettingMutationOptions } from '../principal-setting';
import type { AuthRealm } from '../realm';
import type { AuthPrincipal } from '../types';

/**
 * Purpose of the WebAuthn challenge; must match the current operation on verification.
 */
export type AuthPasskeyChallengePurpose = 'login' | 'registration' | 'secondFactor' | 'verification';

interface AuthPasskeyChallenge {
    challenge: string;

    /**
     * Account the challenge is bound to; passkey login while not logged in has no bound account.
     */
    principalId?: string;
    purpose: AuthPasskeyChallengePurpose;

    /**
     * Session that started the binding; only it can complete the binding. Used only for `registration`.
     */
    sessionId?: string;
}

export const maxAuthPasskeysPerPrincipal = 10;

async function consumePasskeyChallenge(realmName: string, id: string, purpose: AuthPasskeyChallengePurpose) {
    const challenge = await consumeAuthChallenge<AuthPasskeyChallenge>(realmName, 'webauthn', id);
    if (!challenge) throw new AuthError('challengeExpired');
    if (challenge.purpose !== purpose) throw new AuthError('passkeyVerificationFailed');
    return challenge;
}

/**
 * Generates options for passkey verification. Login does not bind an account and lets the client choose a discoverable
 * credential; other purposes bind the account and allow only credentials that account has bound.
 */
export async function createAuthPasskeyAuthenticationOptions(
    realm: Pick<AuthRealm, 'name' | 'webauthn'>,
    purpose: ExcludeStrict<AuthPasskeyChallengePurpose, 'registration'>,
    setting?: AuthPrincipalSetting,
) {
    const webauthn = getRealmWebauthn(realm);
    if (purpose !== 'login' && !setting?.passkeys.length) throw new AuthError('passkeyVerificationFailed');
    const options = await generateAuthenticationOptions({
        allowCredentials: purpose === 'login' ? [] : setting!.passkeys.map(toCredentialDescriptor),
        rpID: webauthn.rpId,
        userVerification: 'required',
    });

    return {
        challengeId: await createAuthChallenge(
            realm.name,
            'webauthn',
            {
                challenge: options.challenge,
                ...setting ? { principalId: setting.principalId.toString() } : {},
                purpose,
            } satisfies AuthPasskeyChallenge,
        ),
        options,
    };
}

export async function createAuthPasskeyRegistrationOptions<P extends AuthPrincipal>(
    realm: AuthRealm<P>,
    principal: P,
    sessionId: string,
    { beforeWrite }: AuthPrincipalSettingMutationOptions = {},
) {
    const webauthn = getRealmWebauthn(realm);
    const setting = await getOrCreateAuthPrincipalSetting(realm, principal._id);
    if (setting.passkeys.length >= maxAuthPasskeysPerPrincipal) throw new AuthError('passkeyLimitReached');
    await beforeWrite?.();
    const displayName = realm.getPrincipalDisplayName(principal);
    const options = await generateRegistrationOptions({
        attestationType: 'none',
        authenticatorSelection: {
            residentKey: 'required',
            userVerification: 'required',
        },
        excludeCredentials: setting.passkeys.map(toCredentialDescriptor),
        rpID: webauthn.rpId,
        rpName: realm.displayName,
        userDisplayName: displayName,
        userID: Buffer.from(setting.webauthnUserHandle, 'base64url'),
        userName: displayName,
    });

    return {
        challengeId: await createAuthChallenge(
            realm.name,
            'webauthn',
            {
                challenge: options.challenge,
                principalId: principal._id.toString(),
                purpose: 'registration',
                sessionId,
            } satisfies AuthPasskeyChallenge,
        ),
        options,
    };
}

/**
 * Finds the account setting from the user handle returned by the client. The result is not yet verified and is used
 * only to obtain the account before verification (e.g. to read the generation counter).
 */
export async function findAuthPrincipalSettingByPasskeyResponse(
    realm: Pick<AuthRealm, 'name'>,
    response: AuthenticationResponseJSON,
) {
    const userHandle = response.response.userHandle;
    if (!userHandle) return;
    return await AuthPrincipalSettingModel
        .findOne({
            realm: realm.name,
            webauthnUserHandle: userHandle,
        })
        .lean<AuthPrincipalSetting>() ?? undefined;
}

function getRealmWebauthn(realm: Pick<AuthRealm, 'webauthn'>) {
    if (!realm.webauthn) throw new AuthError('passkeyUnsupported');
    return realm.webauthn;
}

function toCredentialDescriptor(passkey: AuthPrincipalSettingPasskey) {
    return {
        id: passkey.credentialId,
        transports: passkey.transports as AuthenticatorTransport[],
    };
}

/**
 * Verifies a passkey and returns the credential used. The challenge is read-and-delete and cannot be reused even on
 * failure.
 */
export async function verifyAuthPasskeyAuthentication(
    realm: Pick<AuthRealm, 'name' | 'origin' | 'webauthn'>,
    purpose: ExcludeStrict<AuthPasskeyChallengePurpose, 'registration'>,
    setting: AuthPrincipalSetting,
    challengeId: string,
    response: AuthenticationResponseJSON,
) {
    const webauthn = getRealmWebauthn(realm);
    const challenge = await consumePasskeyChallenge(realm.name, challengeId, purpose);
    if (
        challenge.principalId !== (purpose === 'login' ? undefined : setting.principalId.toString())
        || (response.response.userHandle !== undefined && response.response.userHandle !== setting.webauthnUserHandle)
    ) throw new AuthError('passkeyVerificationFailed');

    const passkey = setting.passkeys.find((passkey) => passkey.credentialId === response.id);
    // Reported separately from other failures: the frontend uses it to tell the password manager to remove this passkey that no longer exists.
    if (!passkey) throw new AuthError('passkeyUnknown');

    let newCounter: number;
    try {
        const verification = await verifyAuthenticationResponse({
            credential: {
                counter: passkey.counter,
                id: passkey.credentialId,
                publicKey: Buffer.from(passkey.publicKey, 'base64url'),
                transports: passkey.transports,
            },
            expectedChallenge: challenge.challenge,
            expectedOrigin: realm.origin,
            expectedRPID: webauthn.rpId,
            requireUserVerification: true,
            response,
        });

        if (!verification.verified) throw new AuthError('passkeyVerificationFailed');
        newCounter = verification.authenticationInfo.newCounter;
    } catch (error) {
        throw new AuthError('passkeyVerificationFailed', { cause: error });
    }

    // Not checked when both the old and new counters are 0 (synced passkeys are always 0); when either is non-zero, the package has already confirmed the new value is greater than the old one.
    // Using the old value as the update condition, of concurrent submissions of the same credential only one passes.
    const updateResult = await AuthPrincipalSettingModel.updateOne(
        {
            _id: setting._id,
            passkeys: {
                $elemMatch: {
                    counter: passkey.counter,
                    credentialId: passkey.credentialId,
                },
            },
        },
        {
            $set: {
                'passkeys.$.counter': newCounter,
                'passkeys.$.lastUsedAt': new EnhancedDate(),
            },
        },
    );

    if (updateResult.matchedCount !== 1) throw new AuthError('passkeyVerificationFailed');
    return passkey;
}

/**
 * Verifies a passkey registration and returns the passkey to bind; writing it into the account setting is the caller's
 * responsibility.
 */
export async function verifyAuthPasskeyRegistration(
    realm: Pick<AuthRealm, 'name' | 'origin' | 'webauthn'>,
    principalId: string,
    sessionId: string,
    challengeId: string,
    response: RegistrationResponseJSON,
    name: string,
): Promise<AuthPrincipalSettingPasskey> {
    const webauthn = getRealmWebauthn(realm);
    const challenge = await consumePasskeyChallenge(realm.name, challengeId, 'registration');
    if (challenge.principalId !== principalId || challenge.sessionId !== sessionId) throw new AuthError('passkeyVerificationFailed');

    try {
        const verification = await verifyRegistrationResponse({
            expectedChallenge: challenge.challenge,
            expectedOrigin: realm.origin,
            expectedRPID: webauthn.rpId,
            requireUserVerification: true,
            response,
        });

        if (!verification.verified) throw new AuthError('passkeyVerificationFailed');
        const {
            aaguid,
            credential,
            credentialDeviceType,
        } = verification.registrationInfo;

        return {
            aaguid,
            counter: credential.counter,
            createdAt: new EnhancedDate(),
            credentialId: credential.id,
            deviceType: credentialDeviceType,
            name,
            publicKey: Buffer.from(credential.publicKey).toString('base64url'),
            transports: credential.transports ?? [],
        };
    } catch (error) {
        throw new AuthError('passkeyVerificationFailed', { cause: error });
    }
}
