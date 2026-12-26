import type { AuthenticationResponseJSON } from '@simplewebauthn/server';
import type { ExtractStrict } from 'type-fest';

import { AuthEventType } from '../../constants/auth';
import type {
    AuthFactor,
    AuthSecondFactor,
} from '../../types/auth';
import { verifyPasswordHash } from '../password-hash';

import { assertAuthIpAccess } from './access';
import {
    createAuthChallenge,
    deleteAuthChallenge,
    getAuthChallenge,
} from './challenge';
import { AuthError } from './errors/auth-error';
import { AuthRateLimitError } from './errors/rate-limit-error';
import { recordAuthEvent } from './event';
import {
    recordAuthFailure,
    verifyAuthFactor,
    verifyAuthPrincipalPassword,
} from './factor';
import type { AuthFactorProof } from './factor';
import {
    findAuthPrincipalSettingByPasskeyResponse,
    verifyAuthPasskeyAuthentication,
} from './passkey/server';
import {
    findAuthPrincipalSetting,
    isAuthTwoFactorRequired,
    listAuthSecondFactors,
} from './principal-setting';
import {
    clearAuthAttempts,
    consumeAuthAttempt,
} from './rate-limit';
import type { AuthRealm } from './realm';
import {
    createAuthSession,
    readAuthSessionGeneration,
} from './session';
import type { CreatedAuthSession } from './session';
import type {
    AuthPrincipal,
    AuthRequestInfo,
} from './types';

type AuthFirstFactor = ExtractStrict<AuthFactor, 'external' | 'password'>;

export type AuthLoginOutcome =
  | {
      challengeId: string;
      factors: AuthSecondFactor[];
      state: 'secondFactorRequired';
  }
  | {
      created: CreatedAuthSession;
      state: 'completed';
  };

interface SecondFactorChallenge {
    firstFactor: AuthFirstFactor;

    /**
     * Generation read before the first verification step; the second step creates the session with it.
     */
    generation: number;
    principalId: string;
}

const maxIdentifierLength = 256;

/**
 * Completes login with the second login step. A failed verification does not consume the challenge and can be retried
 * within the validity period and rate limit; after verification passes, successfully deleting the challenge is the sole
 * condition for allowing it, so the same challenge can succeed only once.
 */
export async function completeAuthSecondFactorLogin<P extends AuthPrincipal>(
    realm: AuthRealm<P>,
    challengeId: string,
    proof: Exclude<AuthFactorProof, { factor: 'code' | 'password' }>,
    request: AuthRequestInfo,
): Promise<AuthLoginOutcome> {
    const challenge = await readSecondFactorChallenge(realm, challengeId);
    const principal = await realm.findActivePrincipalById(challenge.principalId);
    if (!principal) throw new AuthError('invalidCredentials');

    const factor = await verifyAuthFactor(realm, principal, 'secondFactor', proof, request);

    if (!await deleteAuthChallenge(realm.name, 'secondFactor', challengeId)) throw new AuthError('challengeExpired');
    return await issueAuthSession(
        realm,
        challenge.principalId,
        challenge.generation,
        [
            challenge.firstFactor,
            factor,
        ],
        request,
    );
}

/**
 * After the first login step passes: issues a session directly when two-factor is not required; when required, returns
 * a `secondFactor` challenge if a second factor is bound, otherwise issues only a restricted session and reissues a
 * normal session once binding completes.
 */
async function continueAuthLogin(
    realm: Pick<AuthRealm, 'getConfig' | 'name' | 'onEvent' | 'onSessionsRevoked' | 'scope' | 'webauthn'>,
    principalId: string,
    generation: number,
    firstFactor: AuthFirstFactor,
    request: AuthRequestInfo,
): Promise<AuthLoginOutcome> {
    const setting = await findAuthPrincipalSetting(realm, principalId);
    const required = await isAuthTwoFactorRequired(realm, setting);
    const factors = required ? listAuthSecondFactors(realm, setting) : undefined;
    if (!factors?.length) {
        return await issueAuthSession(realm, principalId, generation, [firstFactor], request, required);
    }

    await assertAuthIpAccess(realm, request, principalId);
    return {
        challengeId: await createAuthChallenge(
            realm.name,
            'secondFactor',
            {
                firstFactor,
                generation,
                principalId,
            } satisfies SecondFactorChallenge,
        ),
        factors,
        state: 'secondFactorRequired',
    };
}

/**
 * Reads the account bound to the login second-step challenge, e.g. to generate passkey options for the second factor.
 */
export async function getAuthSecondFactorChallengePrincipalId(realm: Pick<AuthRealm, 'name'>, challengeId: string) {
    return (await readSecondFactorChallenge(realm, challengeId)).principalId;
}

async function issueAuthSession(
    realm: Pick<AuthRealm, 'getConfig' | 'name' | 'onEvent' | 'onSessionsRevoked' | 'scope'>,
    principalId: string,
    generation: number,
    factors: [AuthFactor, ...AuthFactor[]],
    request: AuthRequestInfo,
    restricted = false,
): Promise<AuthLoginOutcome> {
    await assertAuthIpAccess(realm, request, principalId);
    const created = await createAuthSession(
        realm,
        {
            factors,
            generation,
            principalId,
            request,
            restricted,
        },
    );

    await recordAuthEvent(
        realm,
        {
            factor: factors.at(-1)!,
            ...restricted ? { metadata: { restricted } } : {},
            principalId,
            request,
            sessionId: created.session.id,
            type: AuthEventType.LoginSuccess,
        },
    );

    return {
        created,
        state: 'completed',
    };
}

/**
 * Logs in with an externally verified identity (e.g. OAuth): the caller has already confirmed this is the account, and
 * this replaces the "verify password" step; afterwards it is the same as password login (returns a `secondFactor`
 * challenge when a second factor is needed). Throws `invalidCredentials` when the account does not exist or is
 * disabled.
 */
export async function loginWithAuthExternalIdentity<P extends AuthPrincipal>(
    realm: AuthRealm<P>,
    principalId: string,
    request: AuthRequestInfo,
): Promise<AuthLoginOutcome> {
    const generation = await readAuthSessionGeneration(realm, principalId);
    if (!await realm.findActivePrincipalById(principalId)) throw new AuthError('invalidCredentials');
    return await continueAuthLogin(realm, principalId, generation, 'external', request);
}

/**
 * Logs in with a passkey: uses a discoverable credential, so no account needs to be entered first; requires user
 * verification, and passing counts as already satisfying two-factor.
 */
export async function loginWithAuthPasskey<P extends AuthPrincipal>(
    realm: AuthRealm<P>,
    challengeId: string,
    response: AuthenticationResponseJSON,
    request: AuthRequestInfo,
): Promise<AuthLoginOutcome> {
    const setting = await findAuthPrincipalSettingByPasskeyResponse(realm, response);
    if (!setting) throw new AuthError('passkeyUnknown');
    const principalId = setting.principalId.toString();
    const generation = await readAuthSessionGeneration(realm, principalId);
    try {
        await verifyAuthPasskeyAuthentication(realm, 'login', setting, challengeId, response);
    } catch (error) {
        await recordAuthFailure(realm, AuthEventType.LoginFailure, principalId, 'passkey', request, error);
        throw error;
    }

    if (!await realm.findActivePrincipalById(principalId)) throw new AuthError('invalidCredentials');
    return await issueAuthSession(realm, principalId, generation, ['passkey'], request);
}

/**
 * Logs in with a password. A nonexistent account, no password, wrong password, and disabled account return the same
 * error, with a dummy hash keeping the timing the same.
 */
export async function loginWithAuthPassword<P extends AuthPrincipal>(
    realm: AuthRealm<P>,
    rawIdentifier: string,
    password: string,
    request: AuthRequestInfo,
): Promise<AuthLoginOutcome> {
    const identifier = rawIdentifier.trim().slice(0, maxIdentifierLength);
    // Lowercased before being used as the rate limit key; counted whether or not the account exists, so the response does not differ by account existence.
    const attemptsKey = identifier.toLowerCase();
    const identifierAndIp = `${attemptsKey}:${request.ip}`;
    try {
        await consumeAuthAttempt(realm.name, 'passwordByIdentifierAndIp', identifierAndIp);
        await consumeAuthAttempt(realm.name, 'passwordByIdentifier', attemptsKey);
    } catch (error) {
        // Only on the first threshold excess is the account looked up and recorded; later blocked requests no longer read or write the database.
        const principal = error instanceof AuthRateLimitError && error.first
            ? await realm.findPrincipalByIdentifier(identifier)
            : null;

        // Failure records are never awaited on this function's paths: the insert and the realm's `onEvent` would make responses for existing accounts slower. `recordAuthEvent` catches its own errors.
        if (principal) {
            void recordAuthEvent(
                realm,
                {
                    factor: 'password',
                    principalId: principal._id.toString(),
                    request,
                    type: AuthEventType.RateLimited,
                },
            );
        }

        throw error;
    }

    // The generation must be read before the password hash used for verification: first find the ID by account, read the generation, then reload the account.
    // Otherwise, if the password is changed and all sessions kicked between loading and reading the generation, the old password could still obtain a session of the new generation.
    const identifiedId = (await realm.findPrincipalByIdentifier(identifier))?._id.toString();
    const generation = identifiedId ? await readAuthSessionGeneration(realm, identifiedId) : 0;
    const principal = identifiedId ? await realm.findPrincipalById(identifiedId) : null;
    const passwordVerified = principal
        ? await verifyAuthPrincipalPassword(realm, principal, password)
        : await verifyPasswordHash(undefined, password);

    if (!principal || !passwordVerified || !realm.isPrincipalActive(principal)) {
        const failure = new AuthError('invalidCredentials');
        if (principal) {
            void recordAuthFailure(
                realm,
                AuthEventType.LoginFailure,
                principal._id.toString(),
                'password',
                request,
                failure,
            );
        }

        throw failure;
    }

    const principalId = principal._id.toString();
    await clearAuthAttempts(realm.name, 'passwordByIdentifierAndIp', identifierAndIp);
    return await continueAuthLogin(realm, principalId, generation, 'password', request);
}

async function readSecondFactorChallenge(realm: Pick<AuthRealm, 'name'>, id: string) {
    const challenge = await getAuthChallenge<SecondFactorChallenge>(realm.name, 'secondFactor', id);
    if (!challenge) throw new AuthError('challengeExpired');
    return challenge;
}
