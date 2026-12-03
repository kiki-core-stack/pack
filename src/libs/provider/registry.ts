import type { Types } from 'mongoose';
import type { Promisable } from 'type-fest';

import { ProviderError } from './errors/provider-error';

type ProviderClass<P extends ProviderSource, I extends ProviderInstance> = new (provider: P) => I;

interface ProviderInstance {
    close: () => Promisable<void>;
}

interface ProviderRegistryOptions<P extends ProviderSource, I extends ProviderInstance> {
    classes: Partial<Record<P['code'], ProviderClass<P, I>>>;
}

interface ProviderSource {
    _id: Types.ObjectId;
    cacheKey: string;
    code: number;
}

/**
 * Instances are keyed by document and config, so a recreated provider never reuses an instance that captured the old
 * id. Instances of outdated configs stay cached until `closeAll`; configs change rarely, so the cache is not bounded.
 */
export function createProviderRegistry<P extends ProviderSource, I extends ProviderInstance>({ classes }: ProviderRegistryOptions<P, I>) {
    const instances = new Map<string, I>();
    return {
        async closeAll() {
            const results = await Promise.allSettled([...instances.values()].map(async (instance) => await instance.close()));
            instances.clear();
            const errors = results.filter((result) => result.status === 'rejected').map((result): unknown => result.reason);
            if (errors.length) throw new AggregateError(errors, 'Provider cleanup failed');
        },
        get(provider: P) {
            const key = `${provider._id.toHexString()}:${provider.cacheKey}`;
            let instance = instances.get(key);
            if (instance) return instance;
            const InstanceClass = classes[provider.code as P['code']];
            if (!InstanceClass) throw new ProviderError(`Unsupported provider code: ${provider.code}`, { outcome: 'not-accepted' });
            instances.set(key, instance = new InstanceClass(provider));
            return instance;
        },
    };
}
