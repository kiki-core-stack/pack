import type { AuthSecurityOverviewData } from '../../../types/data/auth';

/**
 * Tells the browser's password manager which passkeys of this account are still valid, so it removes ones deleted
 * locally or on other devices. Only effective for the owner's overview; skipped when the browser does not support the
 * WebAuthn Signal API.
 */
export async function signalAcceptedPasskeys(overview: AuthSecurityOverviewData) {
    const userHandle = overview.webauthn?.userHandle;
    if (!userHandle || !globalThis.PublicKeyCredential?.signalAllAcceptedCredentials) return;
    try {
        await PublicKeyCredential.signalAllAcceptedCredentials({
            allAcceptedCredentialIds: overview.passkeys.map((passkey) => passkey.id),
            rpId: overview.webauthn!.rpId,
            userId: userHandle,
        });
    } catch {
        // The password manager may not have this account's passkey; nothing to handle.
    }
}

/**
 * When the backend returns `passkeyUnknown`, asks the browser's password manager to remove that passkey. `rpId` comes
 * from the verification options.
 */
export async function signalUnknownPasskey(rpId: string | undefined, credentialId: string) {
    if (!rpId || !globalThis.PublicKeyCredential?.signalUnknownCredential) return;
    try {
        await PublicKeyCredential.signalUnknownCredential({
            credentialId,
            rpId,
        });
    } catch {
        // A notification failure does not affect the login flow; nothing to handle.
    }
}
