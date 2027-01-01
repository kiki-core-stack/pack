import { cryptoSha256 } from '@kikiutils/shared/crypto-hash';

interface ProviderCacheKeySource {
    apiProxyUrl?: string | undefined;
    code: number;
    config: unknown;
}

/**
 * Identifies a provider instance by everything that decides which account it talks to; also backs the unique index
 * that stops the same setup from being saved twice.
 */
export function buildProviderCacheKey({
    apiProxyUrl,
    code,
    config,
}: ProviderCacheKeySource) {
    return cryptoSha256(JSON.stringify([
        code,
        apiProxyUrl ?? null,
        config,
    ]));
}
