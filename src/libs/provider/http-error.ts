import { getErrorMessage } from '@kikiutils/shared/general';
import { isAxiosError } from 'axios';

import { ProviderError } from './errors/provider-error';

/**
 * A 4xx other than 408 means the provider rejected the request, so it was not acted on; 429 may be retried. Anything
 * else (no response, 408, 5xx) may have been acted on.
 */
export function createProviderErrorFromHttpError(error: unknown) {
    const responseStatus = isAxiosError(error) ? error.response?.status : undefined;
    const notAccepted = responseStatus !== undefined && responseStatus >= 400 && responseStatus < 500 && responseStatus !== 408;
    return new ProviderError(
        getErrorMessage(error),
        {
            cause: error,
            outcome: notAccepted ? 'not-accepted' : 'unknown',
            retryable: responseStatus === 429,
        },
    );
}
