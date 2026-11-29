import { deleteAuthPrincipalSetting } from './principal-setting';
import type { AuthRealm } from './realm';
import { revokeAllAuthSessions } from './session';

/**
 * Clears an account's auth data when the account is deleted. Security events are kept as an audit record.
 */
export async function deleteAuthPrincipalData(realm: Pick<AuthRealm, 'name' | 'onSessionsRevoked'>, principalId: string) {
    await revokeAllAuthSessions(realm, principalId);
    await deleteAuthPrincipalSetting(realm, principalId);
}
