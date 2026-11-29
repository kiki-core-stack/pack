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
        await AuthEventModel.create({
            actorPrincipalId: input.actor?.principalId ?? input.principalId,
            actorRealm: input.actor?.realm ?? realm.name,
            factor: input.factor,
            ip: input.request?.ip,
            metadata: input.metadata,
            principalId: input.principalId,
            realm: realm.name,
            sessionId: input.sessionId,
            type: input.type,
            userAgent: truncateAuthUserAgent(input.request?.userAgent),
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
