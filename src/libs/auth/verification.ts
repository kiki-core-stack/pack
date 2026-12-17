import type { AuthSentCodeData } from '../../types/data/auth';

import {
    consumeAuthChallenge,
    createAuthChallenge,
} from './challenge';
import { createAuthCode } from './code';
import { AuthError } from './errors/auth-error';
import {
    listAuthVerificationFactors,
    verifyAuthFactor,
} from './factor';
import type { AuthFactorProof } from './factor';
import { findAuthPrincipalSetting } from './principal-setting';
import type { AuthRealm } from './realm';
import type {
    AuthPrincipal,
    AuthRequestInfo,
    AuthSession,
} from './types';

interface VerificationGrant {
    operation: string;
    principalId: string;
    sessionId: string;
}

/**
 * Checks and consumes the one-time credential for high-risk operation verification: read-and-delete; it must be bound
 * to the same session and operation name, otherwise throws `verificationRequired` carrying the operation name and the
 * factors the account can verify with.
 */
export async function consumeAuthVerificationGrant<P extends AuthPrincipal>(
    realm: AuthRealm<P>,
    session: AuthSession,
    operation: string,
    grantId?: string,
) {
    const grant = grantId
        ? await consumeAuthChallenge<VerificationGrant>(realm.name, 'verificationGrant', grantId)
        : undefined;

    if (
        grant
        && grant.operation === operation
        && grant.principalId === session.principalId
        && grant.sessionId === session.id
    ) return;

    const principal = await getSessionPrincipal(realm, session);
    throw new AuthError(
        'verificationRequired',
        {
            data: {
                factors: listAuthVerificationFactors(
                    realm,
                    principal,
                    await findAuthPrincipalSetting(realm, session.principalId),
                ),
                operation,
            },
        },
    );
}

/**
 * High-risk operation verification: after verifying the owner with a factor, issues a one-time credential bound to the
 * session and operation name, with no grace period.
 * The operation name may carry a target ID (e.g. `deleteProject:<id>`) so the credential is valid only for that target.
 */
export async function createAuthVerificationGrant<P extends AuthPrincipal>(
    realm: AuthRealm<P>,
    session: AuthSession,
    operation: string,
    proof: AuthFactorProof,
    request: AuthRequestInfo,
) {
    const principal = await getSessionPrincipal(realm, session);
    await verifyAuthFactor(realm, principal, 'verification', proof, request);
    return await createAuthChallenge(
        realm.name,
        'verificationGrant',
        {
            operation,
            principalId: session.principalId,
            sessionId: session.id,
        } satisfies VerificationGrant,
    );
}

async function getSessionPrincipal<P extends AuthPrincipal>(realm: AuthRealm<P>, session: AuthSession) {
    const principal = await realm.findPrincipalById(session.principalId);
    if (!principal) throw new AuthError('sessionInvalid');
    return principal;
}

/**
 * Sends the verification code for high-risk operation verification. Throws `verificationCodeUnavailable` when the
 * verification code is not a factor available to this account, or when the account has no usable recipient address.
 */
export async function sendAuthVerificationCode<P extends AuthPrincipal>(
    realm: AuthRealm<P>,
    session: AuthSession,
): Promise<AuthSentCodeData> {
    const principal = await getSessionPrincipal(realm, session);
    const setting = await findAuthPrincipalSetting(realm, session.principalId);
    if (!realm.messenger || !listAuthVerificationFactors(realm, principal, setting).includes('code')) {
        throw new AuthError('verificationCodeUnavailable');
    }

    // Nobody knows an unsent code; just let it expire.
    const code = await createAuthCode(realm.name, 'verification', session.principalId);
    if (
        !await realm.messenger.send(
            principal,
            {
                code,
                purpose: 'verification',
            },
        )
    ) throw new AuthError('verificationCodeUnavailable');

    const destinationHint = realm.messenger.getDestinationHint?.(principal);
    return destinationHint === undefined ? {} : { destinationHint };
}
