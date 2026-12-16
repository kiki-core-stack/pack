import { AuthError } from './auth-error';

export class AuthRateLimitError extends AuthError {
    /**
     * Whether this is the first time the threshold is exceeded within this counting window.
     */
    readonly first: boolean;

    constructor(first: boolean) {
        super('tooManyAttempts');
        this.first = first;
        this.name = 'AuthRateLimitError';
    }
}
