export type ProviderErrorOutcome = 'not-accepted' | 'unknown';

interface ProviderErrorOptions extends ErrorOptions {
    outcome: ProviderErrorOutcome;
    /**
     * @defaultValue false
     */
    retryable?: boolean;
}

/**
 * Failure of a call to an external provider. `not-accepted`: the provider certainly did not act on the request, so
 * the next provider may be tried. `unknown`: the request may have been acted on and must not be resent.
 */
export class ProviderError extends Error {
    readonly outcome: ProviderErrorOutcome;
    readonly retryable: boolean;

    constructor(message: string, options: ProviderErrorOptions) {
        super(message, options);
        this.name = 'ProviderError';
        this.outcome = options.outcome;
        this.retryable = options.retryable ?? false;
    }
}
