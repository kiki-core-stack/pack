import { cryptoSha256 } from '@kikiutils/shared/crypto-hash';

import { redisClient } from '../../connections/redis';

import { generateRandomToken } from './_internals/crypto';
import { authRedisKey } from './_internals/redis';

export type AuthChallengeType = 'passwordReset' | 'secondFactor' | 'totpSetup' | 'verificationGrant' | 'webauthn';

const authChallengeTtlSeconds: Readonly<Record<AuthChallengeType, number>> = {
    passwordReset: 300,
    secondFactor: 300,
    totpSetup: 600,
    verificationGrant: 120,
    webauthn: 300,
};

/**
 * Reads and deletes the challenge (`GETDEL`); for challenges that allow only one attempt.
 */
export async function consumeAuthChallenge<D>(realmName: string, type: AuthChallengeType, id: string) {
    return parseChallenge<D>(await redisClient.getdel(toChallengeKey(realmName, type, id)));
}

/**
 * Creates a one-time challenge and returns its ID. The ID itself is a secret; Redis uses only its hash as the key.
 */
export async function createAuthChallenge(realmName: string, type: AuthChallengeType, data: object) {
    const id = generateRandomToken();
    await redisClient.set(
        toChallengeKey(realmName, type, id),
        JSON.stringify(data),
        'EX',
        authChallengeTtlSeconds[type].toString(),
    );

    return id;
}

/**
 * Deletes the challenge; returns whether one was actually deleted. After verification passes, the return value is the
 * sole condition for allowing it, ensuring the same challenge can succeed only once.
 */
export async function deleteAuthChallenge(realmName: string, type: AuthChallengeType, id: string) {
    return await redisClient.del(toChallengeKey(realmName, type, id)) === 1;
}

/**
 * Reads the challenge without deleting it; for challenges whose failed verification can be retried.
 */
export async function getAuthChallenge<D>(realmName: string, type: AuthChallengeType, id: string) {
    return parseChallenge<D>(await redisClient.get(toChallengeKey(realmName, type, id)));
}

function parseChallenge<D>(value: null | string) {
    return value === null ? undefined : JSON.parse(value) as D;
}

function toChallengeKey(realmName: string, type: AuthChallengeType, id: string) {
    return authRedisKey(realmName, 'challenge', type, cryptoSha256(id));
}
