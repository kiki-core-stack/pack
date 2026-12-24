import type { Promisable } from 'type-fest';
import type * as z from 'zod';

import type { PlatformScope } from '../../constants/platform';
import type {
    PlatformAuthConfig,
    PlatformConfigByScope,
} from '../../types/platform';
import type { PasswordHash } from '../password-hash';
import { getPlatformConfig } from '../platform/config';

import { getAuthSecretEncryptionKeys } from './secret-encryption';
import type {
    AuthMessage,
    AuthPrincipal,
    AuthRealmEvent,
} from './types';

export type AuthPlatformScope = {
    [S in PlatformScope]: PlatformConfigByScope[S] extends { auth: PlatformAuthConfig } ? S : never;
}[PlatformScope];

/**
 * Operations the realm's account model needs; mongoose models all satisfy this.
 */
export interface AuthPrincipalModel<P extends AuthPrincipal> {
    exists: (filter: { _id: string }) => PromiseLike<unknown>;
    findById: (id: string) => PromiseLike<null | P>;
    updateOne: (
        filter: { _id: P['_id']; password: null | string },
        update: { $set: { password: PasswordHash } },
    ) => PromiseLike<{ matchedCount: number }>;
}

export interface AuthRealm<P extends AuthPrincipal = AuthPrincipal> extends Readonly<Omit<
    AuthRealmOptions<P>,
    'cookieSameSite' | 'webauthn'
>> {
    readonly cookieSameSite: 'lax' | 'strict';

    /**
     * Returns the account only when it exists and `isPrincipalActive` accepts it. Unlike `isPrincipalActive`, `P` appears
     * only in the return type, so functions taking a union of realms can use it.
     */
    findActivePrincipalById: (principalId: string) => Promise<null | P>;
    findPrincipalById: (principalId: string) => Promise<null | P>;

    /**
     * Current auth policy (platform setting, cached locally).
     */
    getConfig: () => Promise<PlatformAuthConfig>;
    readonly webauthn?: Readonly<{ rpId: string }>;
}

/**
 * Channel that delivers verification codes and password reset tokens to the account; the transport (email, SMS,
 * messenger, etc.) and message content are decided by the realm.
 */
export interface AuthRealmMessengerOptions<P extends AuthPrincipal = AuthPrincipal> {
    /**
     * Masked recipient address shown to the user, e.g. `a***@example.com`.
     */
    getDestinationHint?: (principal: P) => string | undefined;

    /**
     * Sends the message and returns whether it was sent; returns false when the account has no usable recipient
     * address.
     */
    send: (principal: P, message: AuthMessage) => Promisable<boolean>;
}

export interface AuthRealmOptions<P extends AuthPrincipal = AuthPrincipal> {
    cookieName: string;

    /**
     * For realms whose frontend determines login state via SSR, set to `lax`; GET routes must then have no write
     * behavior.
     *
     * @defaultValue 'strict'
     */
    cookieSameSite?: 'lax' | 'strict';

    /**
     * Name shown to the user: the issuer in the authenticator app and the site name in passkey prompts.
     */
    displayName: string;

    /**
     * Finds the account by the login account string (leading and trailing whitespace already trimmed); no need to check
     * whether it is enabled.
     */
    findPrincipalByIdentifier: (identifier: string) => Promise<null | P>;

    /**
     * Account name shown in the authenticator app and passkey prompts.
     */
    getPrincipalDisplayName: (principal: P) => string;

    /**
     * Whether the account has a password set; accounts registered with an external identity may have none.
     *
     * @defaultValue The account document's `password` is a non-empty string; with a custom `verifyPassword`, the
     * password does not necessarily exist in the account document, so it is always treated as present.
     */
    hasPassword?: (principal: P) => boolean;
    isPrincipalActive: (principal: P) => boolean;

    /**
     * Supported only when provided: password reset while not logged in, and passing high-risk operation verification
     * with a verification code for accounts without a second factor. Required when accounts may have no password:
     * otherwise an account with neither a password nor a second factor can never pass verification to set either.
     */
    messenger?: AuthRealmMessengerOptions<P>;
    model: AuthPrincipalModel<P>;

    /**
     * Namespace for Redis keys; must not be duplicated across realms.
     */
    name: string;

    /**
     * @defaultValue `strongPasswordSchema`
     */
    newPasswordSchema?: z.ZodType<string>;

    /**
     * Called after each auth event is written, e.g. to send a notification; failures are only logged.
     */
    onEvent?: (event: AuthRealmEvent) => Promisable<void>;

    /**
     * Called after a session is kicked, e.g. to disconnect via ws.io-server; failures are only logged. `sessionIds` may
     * include sessions that already expired or were removed by another request.
     */
    onSessionsRevoked?: (principalId: string, sessionIds: string[]) => Promisable<void>;

    /**
     * Origin of the frontend (e.g. `https://admin.example.com`), used for the Origin check on write requests and for
     * WebAuthn verification; its domain is the passkey `rpId` and must not be changed once any account has bound a
     * passkey.
     */
    origin: string;

    /**
     * How the owner changes their password. `currentPassword`: enter the current password, plus high-risk operation
     * verification if there is a second factor. `verification`: only high-risk operation verification. Always the
     * latter when the account has no password yet.
     *
     * @defaultValue 'currentPassword'
     */
    passwordChange?: 'currentPassword' | 'verification';
    scope: AuthPlatformScope;

    /**
     * Writes the new password and returns whether it was written. May write only if the stored password is still the
     * one `principal` was loaded with; otherwise returns false and must not overwrite a password changed by another
     * request in the meantime.
     *
     * @defaultValue Writes with
     * `updateOne({ _id, password: <hash at load time, null if no password> }, { $set: { password: passwordHash } })`.
     */
    setPassword?: (principal: P, passwordHash: PasswordHash) => Promise<boolean>;

    /**
     * @defaultValue Verifies against the account document's `password` hash.
     */
    verifyPassword?: (principal: P, password: string) => Promise<boolean>;

    /**
     * Whether passkeys are supported.
     */
    webauthn?: true;
}

const authRealmNames = new Set<string>();

/**
 * Looks up a realm by name, e.g. from a route parameter.
 */
export function createAuthRealmLookup<const R extends ReadonlyArray<Pick<AuthRealm, 'name'>>>(realms: R) {
    const realmsByName = new Map<string, R[number]>();
    for (const realm of realms) {
        if (realmsByName.has(realm.name)) throw new Error(`Duplicate auth realm: ${realm.name}`);
        realmsByName.set(realm.name, realm);
    }

    return (name: string): R[number] | undefined => realmsByName.get(name);
}

/**
 * Defines an identity that can log in.
 */
export function defineAuthRealm<P extends AuthPrincipal>(options: AuthRealmOptions<P>): AuthRealm<P> {
    if (!/^[a-z][\da-z-]*$/.test(options.name)) throw new Error(`Invalid auth realm name: ${options.name}`);
    if (authRealmNames.has(options.name)) throw new Error(`Duplicate auth realm: ${options.name}`);
    if (!options.cookieName.startsWith('__Host-')) {
        throw new Error(`Auth realm ${options.name} cookie name must start with __Host-`);
    }

    // Fail at startup on a misconfigured encryption key instead of waiting until the first authenticator binding.
    getAuthSecretEncryptionKeys();
    const origin = URL.parse(options.origin);
    if (!origin || origin.origin !== options.origin) {
        throw new Error(`Invalid origin of auth realm ${options.name}: ${options.origin}`);
    }

    const findPrincipalById = async (principalId: string) => await options.model.findById(principalId);
    const { webauthn, ...realmOptions } = options;
    const realm: AuthRealm<P> = {
        ...realmOptions,
        cookieSameSite: options.cookieSameSite ?? 'strict',
        findActivePrincipalById: async (principalId) => {
            const principal = await findPrincipalById(principalId);
            return principal && options.isPrincipalActive(principal) ? principal : null;
        },
        findPrincipalById,
        getConfig: async () => (await getPlatformConfig(options.scope)).auth,
        ...webauthn ? { webauthn: { rpId: origin.hostname } } : {},
    };

    authRealmNames.add(realm.name);
    return realm;
}
