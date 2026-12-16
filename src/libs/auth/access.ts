import { checkPlatformIpAccessPolicy } from '../platform/ip-access-policy';

import { AuthError } from './errors/auth-error';
import type { AuthRealm } from './realm';
import { authenticateAuthSession } from './session';
import type { AuthSessionRealm } from './session';
import type {
    AuthRequestInfo,
    AuthSession,
} from './types';

export async function assertAuthIpAccess(realm: Pick<AuthRealm, 'scope'>, request: AuthRequestInfo, principalId?: string) {
    const result = await checkPlatformIpAccessPolicy(request.ip, realm.scope, principalId);
    if (!result.allowed) throw new AuthError('forbidden');
}

/**
 * Verifies the token carried by a long-lived connection (e.g. ws.io), used for the handshake and for periodic
 * re-verification during the connection. Returns undefined when invalid or restricted; throws `forbidden` when the IP
 * is not allowed.
 *
 * Does not extend the session: a live connection does not count as activity, and the idle timeout considers only HTTP
 * requests. The `Origin` check is handled by the service accepting the connection during the handshake.
 */
export async function authenticateAuthConnection(
    realm: AuthSessionRealm & Pick<AuthRealm, 'scope'>,
    token: string,
    request: AuthRequestInfo,
): Promise<AuthSession | undefined> {
    const session = await authenticateAuthSession(realm, token);
    if (!session || session.restricted) return;
    await assertAuthIpAccess(realm, request, session.principalId);
    return session;
}
