import { EnhancedDate } from '@kikiutils/shared/classes/enhanced-date';
import { pick } from 'es-toolkit';
import type {
    Context,
    Env,
    Input,
    MiddlewareHandler,
} from 'hono';

import { AuthError } from '../../../../libs/auth/errors/auth-error';
import type { AuthRealm } from '../../../../libs/auth/realm';
import { listAuthSessions } from '../../../../libs/auth/session';
import type {
    AuthOperationContext,
    AuthPrincipal,
    AuthRequestInfo,
    AuthSession,
} from '../../../../libs/auth/types';
import * as z from '../../../../libs/zod/backend';
import type { AuthSessionData } from '../../../../types/data/auth';
import type {
    AuthRouteDefinition,
    AuthRouteMeta,
    HonoAuthOptions,
} from '../../../types/auth';
import { apiValidator } from '../../api/validator';

import { getAuthRequestInfo } from './context';

export interface AuthRoutesContext<P extends AuthPrincipal> {
    assertVerification: (ctx: Context, operation: string) => Promise<void>;
    getOperationContext: (ctx: Context) => AuthOperationContext;
    getPrincipal: (ctx: Context) => Promise<P>;
    getRequest: (ctx: Context) => AuthRequestInfo;

    /**
     * The authenticated session; only for routes that require login.
     */
    getSession: (ctx: Context) => AuthSession;
    realm: AuthRealm<P>;
}

export const accountSchema = z.string().trim().min(1).max(256);
// A code typed in by the user: TOTP, recovery code or a verification code sent by the realm.
export const codeSchema = z.string().trim().min(1).max(64);
export const idSchema = z.string().min(1).max(1024);

// The WebAuthn responses are verified by the WebAuthn library; only their outline is validated here, plus the user handle, which a passkey login looks the account up with before anything is verified.
export const webauthnResponseSchema = z.looseObject({
    id: idSchema,
    rawId: z.string(),
    response: z.looseObject({ userHandle: z.string().max(128).optional() }),
    type: z.literal('public-key'),
});

export const secondFactorProofSchema = z.discriminatedUnion(
    'factor',
    [
        z.object({
            code: codeSchema,
            factor: z.enum([
                'recoveryCode',
                'totp',
            ]),
        }),
        z.object({
            challengeId: idSchema,
            factor: z.literal('passkey'),
            response: webauthnResponseSchema,
        }),
    ],
);

export function authJson<S extends z.ZodRawShape>(shape: S) {
    return apiValidator('json', z.object(shape));
}

export function createAuthRoutesContext<P extends AuthPrincipal>(
    realm: AuthRealm<P>,
    options: HonoAuthOptions,
    assertVerification: AuthRoutesContext<P>['assertVerification'],
): AuthRoutesContext<P> {
    const getRequest = (ctx: Context) => getAuthRequestInfo(ctx, options);
    const getSession = (ctx: Context) => ctx.authSession!;
    return {
        assertVerification,
        getOperationContext: (ctx) => ({
            request: getRequest(ctx),
            sessionId: getSession(ctx).id,
        }),
        async getPrincipal(ctx) {
            const principal = await realm.findPrincipalById(getSession(ctx).principalId);
            if (!principal) throw new AuthError('sessionInvalid');
            return principal;
        },
        getRequest,
        getSession,
        realm,
    };
}

export function defineAuthRoute<I extends Input>(meta: AuthRouteMeta, ...handlers: Array<MiddlewareHandler<Env, string, I>>): AuthRouteDefinition {
    return {
        handlers: handlers as MiddlewareHandler[],
        meta,
    };
}

export async function listAuthSessionData(realm: Pick<AuthRealm, 'getConfig' | 'name'>, principalId: string, currentSessionId?: string) {
    const sessions = await listAuthSessions(realm, principalId);
    return {
        count: sessions.length,
        list: sessions.map((session): AuthSessionData => ({
            ...pick(
                session,
                [
                    'approvedBySessionId',
                    'ip',
                    'userAgent',
                ],
            ),
            createdAt: new EnhancedDate(session.createdAt).toISOString(),
            current: session.id === currentSessionId,
            factors: session.factors,
            id: session.id,
            lastActiveAt: new EnhancedDate(session.lastActiveAt).toISOString(),
        })),
    };
}
