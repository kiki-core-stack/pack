import { pick } from 'es-toolkit';

import { AuthEventModel } from '../../models/auth/event';
import { logger } from '../_internals/logger';

import type { AuthRealm } from './realm';
import type { RecordAuthEventInput } from './types';

const maxAuthUserAgentLength = 512;

/**
 * Writes an auth event and calls the realm's `onEvent`. Failures to write or call back are only logged and never fail
 * the original operation.
 */
export async function recordAuthEvent(realm: Pick<AuthRealm, 'name' | 'onEvent'>, input: RecordAuthEventInput) {
    try {
        const ip = input.request?.ip;
        const userAgent = truncateAuthUserAgent(input.request?.userAgent);
        await AuthEventModel.create({
            ...pick(
                input,
                [
                    'factor',
                    'metadata',
                    'sessionId',
                ],
            ),
            actorPrincipalId: input.actor?.principalId ?? input.principalId,
            actorRealm: input.actor?.realm ?? realm.name,
            ...ip === undefined ? {} : { ip },
            principalId: input.principalId,
            realm: realm.name,
            type: input.type,
            ...userAgent === undefined ? {} : { userAgent },
        });

        await realm.onEvent?.({
            ...input,
            realm: realm.name,
        });
    } catch (error) {
        logger.error(
            'Failed to record auth event',
            {
                error,
                realm: realm.name,
                type: input.type,
            },
        );
    }
}

/**
 * The User-Agent is client-controlled; truncated before storage so it cannot be used to inflate data.
 */
export function truncateAuthUserAgent(userAgent?: string) {
    return userAgent?.slice(0, maxAuthUserAgentLength) || undefined;
}
