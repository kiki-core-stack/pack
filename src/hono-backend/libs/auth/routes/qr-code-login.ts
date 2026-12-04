import { authVerificationOperations } from '../../../../constants/auth';
import {
    createAuthQrCodeLogin,
    decideAuthQrCodeLogin,
    getAuthQrCodeLoginInfo,
    pollAuthQrCodeLogin,
} from '../../../../libs/auth/qr-code-login';
import type { AuthPrincipal } from '../../../../libs/auth/types';
import {
    createApiSuccessResponse,
    replaceAuthSessionCookie,
} from '../_internals/context';
import {
    authJson,
    defineAuthRoute,
    idSchema,
} from '../_internals/route';
import type { AuthRoutesContext } from '../_internals/route';

const qrTokenValidator = authJson({ qrToken: idSchema });

export function createAuthQrCodeLoginRoutes<P extends AuthPrincipal>({
    assertVerification,
    getRequest,
    getSession,
    realm,
}: AuthRoutesContext<P>) {
    return {
        approve: defineAuthRoute(
            {},
            qrTokenValidator,
            async (ctx) => {
                const { qrToken } = ctx.req.valid('json');
                // The request is looked up first, so an expired QR code does not use up a verification grant.
                await getAuthQrCodeLoginInfo(realm, qrToken);
                if ((await realm.getConfig()).qrCodeLoginApprovalRequiresVerification) {
                    await assertVerification(ctx, authVerificationOperations.approveQrCodeLogin);
                }

                await decideAuthQrCodeLogin(realm, getSession(ctx), qrToken, true, getRequest(ctx));
                return createApiSuccessResponse(ctx);
            },
        ),
        create: defineAuthRoute(
            { noLoginRequired: true },
            async (ctx) => createApiSuccessResponse(ctx, await createAuthQrCodeLogin(realm, getRequest(ctx))),
        ),
        getInfo: defineAuthRoute(
            {},
            qrTokenValidator,
            async (ctx) => createApiSuccessResponse(
                ctx,
                {
                    ...await getAuthQrCodeLoginInfo(realm, ctx.req.valid('json').qrToken),
                    requiresVerification: (await realm.getConfig()).qrCodeLoginApprovalRequiresVerification,
                },
            ),
        ),
        poll: defineAuthRoute(
            { noLoginRequired: true },
            authJson({
                pollSecret: idSchema,
                qrToken: idSchema,
            }),
            async (ctx) => {
                const data = ctx.req.valid('json');
                const outcome = await pollAuthQrCodeLogin(realm, data.qrToken, data.pollSecret, getRequest(ctx));
                if (outcome.state === 'completed') await replaceAuthSessionCookie(ctx, realm, outcome.created);
                return createApiSuccessResponse(ctx, { state: outcome.state });
            },
        ),
        reject: defineAuthRoute(
            {},
            qrTokenValidator,
            async (ctx) => {
                await decideAuthQrCodeLogin(
                    realm,
                    getSession(ctx),
                    ctx.req.valid('json').qrToken,
                    false,
                    getRequest(ctx),
                );

                return createApiSuccessResponse(ctx);
            },
        ),
    };
}
