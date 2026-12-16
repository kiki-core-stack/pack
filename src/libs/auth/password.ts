import { AuthEventType } from '../../constants/auth';
import { logger } from '../_internals/logger';

import { assertAuthIpAccess } from './access';
import {
    consumeAuthChallenge,
    createAuthChallenge,
    getAuthChallenge,
} from './challenge';
import { AuthError } from './errors/auth-error';
import { AuthRateLimitError } from './errors/rate-limit-error';
import { recordAuthEvent } from './event';
import {
    hasAuthPassword,
    verifyAuthPrincipalPassword,
} from './factor';
import {
    findAuthPrincipalSetting,
    hasAuthSecondFactor,
} from './principal-setting';
import {
    clearAuthAttempts,
    consumeAuthAttempt,
    consumeAuthPrincipalAttempt,
} from './rate-limit';
import type { AuthRealm } from './realm';
import {
    readAuthSessionGeneration,
    revokeAllAuthSessionsAround,
} from './session';
import type {
    AuthOperationContext,
    AuthPrincipal,
    AuthRequestInfo,
} from './types';

interface PasswordResetChallenge {
    /**
     * Session generation at creation time. Every password write kicks all sessions and advances the generation, so
     * tokens sent earlier become invalid.
     */
    generation: number;
    principalId: string;
}

const maxPasswordOverwriteAttempts = 3;

/**
 * The owner changes their password; on success kicks all sessions (including the current device that `sessionId`
 * belongs to). Two modes depending on the realm's `passwordChange`:
 *
 * - `currentPassword` (default): the current password must be entered, plus high-risk operation verification if the
 *   account has a second factor; writes only if the password is still the one just verified.
 * - `verification`, or when the account has no password yet: only high-risk operation verification is needed; the
 *   current password is not compared.
 *
 * `assertVerification` consumes the high-risk operation verification credential; when the current password is required
 * it is called after the password is confirmed, so a wrong password does not use up the credential in vain.
 */
export async function changeAuthPassword<P extends AuthPrincipal>(
    realm: AuthRealm<P>,
    principal: P,
    sessionId: string,
    currentPassword: string | undefined,
    newPassword: string,
    request: AuthRequestInfo,
    assertVerification: () => Promise<void>,
) {
    const principalId = principal._id.toString();
    if (isAuthCurrentPasswordRequired(realm, principal)) {
        await consumeAuthPrincipalAttempt(realm, 'currentPasswordByPrincipal', principalId, 'password', request);
        if (currentPassword === undefined || !await verifyAuthPrincipalPassword(realm, principal, currentPassword)) {
            throw new AuthError('incorrectPassword');
        }

        await clearAuthAttempts(realm.name, 'currentPasswordByPrincipal', principalId);
        if (hasAuthSecondFactor(realm, await findAuthPrincipalSetting(realm, principalId))) await assertVerification();
        // Write only if the password is still the one just verified: if another request (e.g. an admin reset) changed the password in the meantime, a newer password must not be overwritten.
        // When nothing was written, verify once more with the latest account: the automatic rehash during verification replaces the hash while the password stays the same, in which case write again with the new hash.
        await revokeAllAuthSessionsAround(
            realm,
            principalId,
            async () => {
                if (await setAuthPassword(realm, principal, newPassword)) return;
                const reloadedPrincipal = await realm.findPrincipalById(principalId);
                if (
                    !reloadedPrincipal
                    || !await verifyAuthPrincipalPassword(realm, reloadedPrincipal, currentPassword)
                    || !await setAuthPassword(realm, reloadedPrincipal, newPassword)
                ) throw new AuthError('incorrectPassword');
            },
        );
    } else {
        await assertVerification();
        await overwriteAuthPassword(realm, principalId, newPassword);
    }

    await recordAuthEvent(
        realm,
        {
            principalId,
            request,
            sessionId,
            type: AuthEventType.PasswordChanged,
        },
    );
}

/**
 * Second step of password reset while not logged in: sets the new password with the token the account received and
 * kicks all sessions. The token is read-and-delete and can be used only once.
 * Does not issue a session; after the reset, login proceeds as usual (including the second factor). The same error is
 * returned when the token is invalid, the account does not exist or is disabled, or the account's sessions were all
 * kicked after the token was sent (e.g. the password was already changed). The account's IP access policy applies as
 * well.
 */
export async function completeAuthPasswordReset<P extends AuthPrincipal>(
    realm: AuthRealm<P>,
    token: string,
    newPassword: string,
    request: AuthRequestInfo,
) {
    const challenge = await consumeAuthChallenge<PasswordResetChallenge>(realm.name, 'passwordReset', token);
    if (!challenge || !await findPasswordResetPrincipal(realm, challenge.principalId, challenge.generation)) throw new AuthError('challengeExpired');

    // A request while not logged in was checked against the IP access policy only by scope; once the account is known, the account's own policy must pass too.
    await assertAuthIpAccess(realm, request, challenge.principalId);
    await writePasswordReset(realm, challenge.principalId, newPassword, { request }, challenge.generation);
}

/**
 * The account bound to the password reset challenge; returns undefined when the account does not exist or is disabled,
 * or its sessions were all kicked after creation.
 */
async function findPasswordResetPrincipal<P extends AuthPrincipal>(
    realm: AuthRealm<P>,
    principalId: string,
    generation: number,
) {
    const principal = await realm.findActivePrincipalById(principalId);
    if (principal && generation === await readAuthSessionGeneration(realm, principalId)) return principal;
}

/**
 * Reads the account bound to a password reset token without consuming the token, e.g. for the reset password page to
 * show who is being reset; returns undefined when the token is invalid, under the same conditions as
 * `completeAuthPasswordReset` (except the IP access policy).
 */
export async function getAuthPasswordResetPrincipal<P extends AuthPrincipal>(realm: AuthRealm<P>, token: string) {
    const challenge = await getAuthChallenge<PasswordResetChallenge>(realm.name, 'passwordReset', token);
    return challenge && await findPasswordResetPrincipal(realm, challenge.principalId, challenge.generation);
}

export function isAuthCurrentPasswordRequired<P extends AuthPrincipal>(realm: AuthRealm<P>, principal: P) {
    return realm.passwordChange !== 'verification' && hasAuthPassword(realm, principal);
}

/**
 * Writes the new password without comparing the current one, kicking all sessions before and after. The write is still
 * conditioned on the "password at load time"; retries with the latest account when another request changed the password
 * in the meantime.
 */
async function overwriteAuthPassword<P extends AuthPrincipal>(
    realm: AuthRealm<P>,
    principalId: string,
    password: string,
    expectedGeneration?: number,
) {
    await revokeAllAuthSessionsAround(
        realm,
        principalId,
        async () => {
            for (let attempt = 0; attempt < maxPasswordOverwriteAttempts; attempt++) {
                // The first kick advanced the token's generation once. A later kick invalidates retries.
                const principal = expectedGeneration === undefined
                    ? await realm.findPrincipalById(principalId)
                    : await findPasswordResetPrincipal(realm, principalId, expectedGeneration + 1);

                if (!principal) throw new AuthError(expectedGeneration === undefined ? 'invalidCredentials' : 'challengeExpired');
                if (await setAuthPassword(realm, principal, password)) return;
            }

            throw new Error('Auth principal password kept changing while being overwritten');
        },
        expectedGeneration,
    );
}

/**
 * First step of password reset while not logged in: sends the reset token to the account. Returns normally whether or
 * not the account exists or the message was sent, and does not wait for sending to finish, so the response does not
 * reveal whether the account exists.
 *
 * Accepted trade-off: repeated requests by others use up the account's send quota, so its owner gets no new link until
 * the window ends.
 */
export async function requestAuthPasswordReset<P extends AuthPrincipal>(
    realm: AuthRealm<P>,
    rawIdentifier: string,
    request: AuthRequestInfo,
) {
    const messenger = realm.messenger;
    if (!messenger) throw new AuthError('forbidden');
    await consumeAuthAttempt(realm.name, 'unauthenticatedChallengeByIp', request.ip ?? '');
    void (async () => {
        const principal = await realm.findPrincipalByIdentifier(rawIdentifier.trim());
        if (!principal || !realm.isPrincipalActive(principal)) return;
        const principalId = principal._id.toString();
        await consumeAuthAttempt(realm.name, 'passwordResetSendByPrincipal', principalId);
        await messenger.send(
            principal,
            {
                purpose: 'passwordReset',
                token: await createAuthChallenge(
                    realm.name,
                    'passwordReset',
                    {
                        generation: await readAuthSessionGeneration(realm, principalId),
                        principalId,
                    } satisfies PasswordResetChallenge,
                ),
            },
        );
    })().catch((error: unknown) => {
        // Exceeding the send threshold is an expected outcome.
        if (error instanceof AuthRateLimitError) return;
        logger.error(
            'Failed to send auth password reset token',
            {
                error,
                realm: realm.name,
            },
        );
    });
}

/**
 * Resets an account's password (without comparing the current one) and kicks all sessions, e.g. password reset while
 * not logged in; `context` records the operator and the request. Project code that writes only the password calls this;
 * writing the password together with other fields goes through `revokeAllAuthSessionsAround`.
 */
export async function resetAuthPassword<P extends AuthPrincipal>(
    realm: AuthRealm<P>,
    principalId: string,
    newPassword: string,
    context: AuthOperationContext,
) {
    await writePasswordReset(realm, principalId, newPassword, context);
}

async function setAuthPassword<P extends AuthPrincipal>(realm: AuthRealm<P>, principal: P, password: string) {
    if (realm.setPassword) return await realm.setPassword(principal, password);
    const updateResult = await realm.model.updateOne(
        {
            _id: principal._id,
            password: (principal as P & { password?: string }).password ?? null,
        },
        { $set: { password } },
    );

    return updateResult.matchedCount === 1;
}

async function writePasswordReset<P extends AuthPrincipal>(
    realm: AuthRealm<P>,
    principalId: string,
    newPassword: string,
    context: AuthOperationContext,
    expectedGeneration?: number,
) {
    await overwriteAuthPassword(realm, principalId, newPassword, expectedGeneration);
    await recordAuthEvent(
        realm,
        {
            ...context,
            principalId,
            type: AuthEventType.PasswordReset,
        },
    );
}
