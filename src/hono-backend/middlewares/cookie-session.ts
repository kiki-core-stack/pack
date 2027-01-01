import { EnhancedDate } from '@kikiutils/shared/classes/enhanced-date';
import type {
    Context,
    MiddlewareHandler,
} from 'hono';
import {
    deleteCookie,
    getCookie,
    setCookie,
} from 'hono/cookie';
import onChange from 'on-change';

import { createSecretEncryption } from '../../libs/secret-encryption';
import type {
    CookieSessionData,
    CookieSessionOptions,
    CookieSessionTokenHandler,
    PartialCookieSessionData,
} from '../types/cookie-session';

declare module 'hono' {
    interface Context {
        clearCookieSession: () => void;

        /**
         * Data stored in the encrypted cookie; assigning to it saves the cookie automatically.
         */
        cookieSession: PartialCookieSessionData;
        popCookieSession: <K extends keyof CookieSessionData>(key: K) => CookieSessionData[K] | undefined;
    }
}

type StoredData = [issuedAtMs: number, data: PartialCookieSessionData];

const encryptionContext = 'cookie-session';

/**
 * Cookie session as an encrypted (AES-256-GCM) and tamper-proof token holding small per-browser data, e.g. OAuth state.
 *
 * It is stateless: nothing is stored on the server, so an old token stays valid until it expires. Do not rely on it for
 * single-use values or revocation; use a server-side store for those.
 */
export function cookieSession(options: CookieSessionOptions): MiddlewareHandler {
    const encryption = createSecretEncryption({
        keyDerivationInfo: 'kcs:cookie-session',
        keys: options.keys,
    });

    const maxAgeSeconds = options.maxAge ?? 86400;
    const maxTokenLength = options.maxTokenLength ?? 3800;
    const { tokenHandler } = options;

    function decrypt(token: string) {
        const result = encryption.decrypt(token, encryptionContext);
        if (!result) return;
        const [issuedAt, sessionData] = JSON.parse(result.value) as StoredData;
        return new EnhancedDate(issuedAt).addSeconds(maxAgeSeconds).isFuture() ? sessionData : undefined;
    }

    function encrypt(sessionData: PartialCookieSessionData) {
        return encryption.encrypt(
            JSON.stringify([
                EnhancedDate.now(),
                sessionData,
            ] satisfies StoredData),
            encryptionContext,
        );
    }

    return async (ctx, next) => {
        let changed = false;
        let cleared = false;
        const token = tokenHandler.get(ctx);
        const decryptedData = token ? decrypt(token) : undefined;
        if (token && !decryptedData) tokenHandler.delete(ctx);

        const track = (sessionData: PartialCookieSessionData) => {
            const proxy = onChange(
                sessionData,
                () => {
                    onChange.unsubscribe(proxy);
                    changed = true;
                    cleared = false;
                },
                { ignoreSymbols: true },
            );

            return proxy;
        };

        ctx.cookieSession = track(decryptedData ?? {});
        ctx.clearCookieSession = () => {
            onChange.unsubscribe(ctx.cookieSession);
            cleared = true;
            ctx.cookieSession = track({});
        };

        ctx.popCookieSession = (key) => {
            const value = ctx.cookieSession[key];
            if (value !== undefined) delete ctx.cookieSession[key];
            return value;
        };

        // Hono turns handler errors into responses, so this also runs for error responses.
        await next();
        if (cleared) {
            if (decryptedData) tokenHandler.delete(ctx);
            ctx.header('cache-control', 'no-store');
        } else if (changed) {
            const newToken = encrypt(ctx.cookieSession);
            if (newToken.length > maxTokenLength) {
                throw new Error(`Cookie session token is too large (${newToken.length} > ${maxTokenLength})`);
            }

            tokenHandler.set(ctx, newToken, maxAgeSeconds);
            ctx.header('cache-control', 'no-store');
        }
    };
}

/**
 * Token handler keeping the token in a `__Host-` cookie (HttpOnly, Secure, SameSite=Strict).
 */
export function createCookieTokenHandler(name = 'session'): CookieSessionTokenHandler {
    return {
        delete: (ctx) => {
            deleteCookie(
                ctx,
                name,
                {
                    path: '/',
                    prefix: 'host',
                    secure: true,
                },
            );
        },
        get: (ctx) => getCookie(ctx, name, 'host'),
        set: (ctx, token, maxAgeSeconds) => {
            setCookie(
                ctx,
                name,
                token,
                {
                    httpOnly: true,
                    maxAge: maxAgeSeconds,
                    path: '/',
                    prefix: 'host',
                    sameSite: 'strict',
                    secure: true,
                },
            );
        },
    };
}

/**
 * Token handler keeping the token in a request header and a `set-<name>` response header, for non-browser clients.
 */
export function createHeaderTokenHandler(name = 'session'): CookieSessionTokenHandler {
    return {
        delete: (ctx: Context) => {
            ctx.header(`set-${name}`, '');
        },
        get: (ctx) => ctx.req.header(name),
        set: (ctx, token) => {
            ctx.header(`set-${name}`, token);
        },
    };
}
