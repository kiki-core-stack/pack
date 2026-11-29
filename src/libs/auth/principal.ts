import { deleteAuthPrincipalSetting } from './principal-setting';
import type { AuthRealm } from './realm';
import { revokeAllAuthSessions } from './session';
import type { AuthPrincipal } from './types';

// Functions

/**
 * 帳號被刪除時清除其 auth 資料。安全性事件保留作為稽核紀錄。
 */
export async function deleteAuthPrincipalData<P extends AuthPrincipal>(realm: AuthRealm<P>, principalId: string) {
    await revokeAllAuthSessions(realm, principalId);
    await deleteAuthPrincipalSetting(realm, principalId);
}
