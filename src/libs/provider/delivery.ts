import { ProviderError } from './errors/provider-error';

/**
 * Call right before a delivery request: an abort during the request leaves its outcome unknown.
 */
export function assertDeliveryNotCancelled(signal?: AbortSignal) {
    if (!signal?.aborted) return;
    throw new ProviderError(
        'Delivery cancelled before the provider call',
        {
            outcome: 'not-accepted',
            retryable: true,
        },
    );
}
