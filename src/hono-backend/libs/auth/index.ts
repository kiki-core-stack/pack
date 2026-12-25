import type { Context } from 'hono';
import { getCookie } from 'hono/cookie';

import { authVerificationHeaderName } from '../../../constants/auth';
import { assertAuthIpAccess } from '../../../libs/auth/access';
import { AuthError } from '../../../libs/auth/errors/auth-error';
import { loginWithAuthExternalIdentity } from '../../../libs/auth/login';
import type { AuthRealm } from '../../../libs/auth/realm';
import {
    authenticateAuthSession,
    touchAuthSession,
} from '../../../libs/auth/session';
import type {
    AuthPrincipal,
    AuthSession,
} from '../../../libs/auth/types';
import { consumeAuthVerificationGrant } from '../../../libs/auth/verification';
import * as apiErrors from '../../api-errors';
import type { ApiErrorDefinition } from '../../types/api';
import type {
    AuthRouteMeta,
    HonoAuthOptions,
} from '../../types/auth';

import {
    applyAuthLoginOutcome,
    deleteAuthSessionCookie,
    getAuthRequestInfo,
} from './_internals/context';
import { createAuthRoutes } from './routes';
import { createAuthManagementRoutes } from './routes/management';
import type { AuthManagementRoutesOptions } from './routes/management';

export type HonoAuth<P extends AuthPrincipal = AuthPrincipal> = ReturnType<typeof createHonoAuth<P>>;

const safeHttpMethods = new Set([
    'GET',
    'HEAD',
    'OPTIONS',
]);

/**
 * Hono bindings of an auth realm: request authentication, the self-service routes and the management routes.
 * Backends forward the routes from their own route files and call `authenticate` in a route middleware.
 */
export function createHonoAuth<P extends AuthPrincipal>(realm: AuthRealm<P>, options: HonoAuthOptions) {
    /**
     * Consumes the one-time verification grant of a high-risk operation from the `X-Auth-Verification` header.
     */
    async function assertVerification(ctx: Context, operation: string) {
        if (!ctx.authSession) throw new AuthError('unauthorized');
        await consumeAuthVerificationGrant(
            realm,
            ctx.authSession,
            operation,
            ctx.req.header(authVerificationHeaderName),
        );
    }

    /**
     * Authenticates the request and enforces the route's auth requirements; sets `ctx.authSession`. The idle timeout is
     * extended only after every check passes, so rejected requests never extend a session.
     */
    async function authenticate(ctx: Context, meta: AuthRouteMeta = {}) {
        const request = getAuthRequestInfo(ctx, options);
        const token = getCookie(ctx, realm.cookieName);
        let session: AuthSession | undefined;
        if (token) {
            session = await authenticateAuthSession(realm, token);
            if (!session) deleteAuthSessionCookie(ctx, realm);
        }

        // Sibling entrances under the same registrable domain are same-site, so SameSite cookies do not stop them.
        // `hono/csrf` is not used: it skips JSON content types.
        if (!safeHttpMethods.has(ctx.req.method) && ctx.req.header('origin') !== realm.origin) {
            throw new AuthError('originNotAllowed');
        }

        await assertAuthIpAccess(realm, request, session?.principalId);
        if (!session) {
            if (meta.noLoginRequired) return;
            throw new AuthError(token ? 'sessionInvalid' : 'unauthorized');
        }

        ctx.authSession = session;
        if (!meta.noLoginRequired && session.restricted && !meta.allowRestrictedSession) {
            throw new AuthError('secondFactorSetupRequired');
        }

        if (meta.verification) {
            await assertVerification(
                ctx,
                typeof meta.verification === 'string' ? meta.verification : meta.verification(ctx),
            );
        }

        await touchAuthSession(realm, session);
    }

    /**
     * Logs in an account whose identity the backend has verified by other means (e.g. OAuth), in place of the
     * password step: sets the session cookie, or returns the second factor challenge when one is needed.
     */
    async function loginWithExternalIdentity(ctx: Context, principalId: string) {
        return await applyAuthLoginOutcome(
            ctx,
            realm,
            await loginWithAuthExternalIdentity(realm, principalId, getAuthRequestInfo(ctx, options)),
        );
    }

    return {
        assertVerification,
        authenticate,
        createManagementRoutes: (managementOptions: AuthManagementRoutesOptions) => createAuthManagementRoutes(
            realm,
            options,
            managementOptions,
        ),
        loginWithExternalIdentity,
        realm,
        routes: createAuthRoutes(realm, options, assertVerification),
    };
}

/**
 * The errors `HonoAuth.authenticate` can throw for a route, for the docs responses of the route middleware calling it.
 * Keep in sync with `authenticate`.
 *
 * @example
 * ```ts
 * useRouteMiddleware('/api/*', handler, { responses: (route) => apiDocs.errors(...getAuthRouteErrors(route)) });
 * ```
 */
export function getAuthRouteErrors({ meta, method }: { meta: AuthRouteMeta; method: string }) {
    const errors: ApiErrorDefinition[] = [apiErrors.common.forbidden];
    if (!safeHttpMethods.has(method.toUpperCase())) errors.push(apiErrors.auth.originNotAllowed);
    if (!meta.noLoginRequired) {
        errors.push(apiErrors.auth.sessionInvalid, apiErrors.common.unauthorized);
        if (!meta.allowRestrictedSession) errors.push(apiErrors.auth.secondFactorSetupRequired);
    }

    if (meta.verification) errors.push(apiErrors.auth.verificationRequired);
    return errors;
}
