import type {
    ExcludeStrict,
    SetRequired,
} from 'type-fest';

import type { AuthVerificationRequiredErrorData } from '../../../types/api';

export type AuthErrorCode =
  | 'challengeExpired'
  | 'forbidden'
  | 'incorrectPassword'
  | 'invalidCredentials'
  | 'invalidVerificationCode'
  | 'originNotAllowed'
  | 'passkeyLimitReached'
  | 'passkeyUnknown'
  | 'passkeyUnsupported'
  | 'passkeyVerificationFailed'
  | 'qrCodeLoginDisabled'
  | 'qrCodeLoginExpired'
  | 'secondFactorNotConfigured'
  | 'secondFactorSetupRequired'
  | 'sessionInvalid'
  | 'tooManyAttempts'
  | 'totpAlreadyConfigured'
  | 'twoFactorEnforced'
  | 'unauthorized'
  | 'verificationCodeUnavailable'
  | 'verificationRequired';

interface AuthErrorOptions extends ErrorOptions {
    /**
     * Data returned to the client along with the error.
     */
    data?: AuthVerificationRequiredErrorData;
}

/**
 * Expected failures of the auth flow. The `hono-backend` error handler maps `code` to an API error in the HTTP
 * response.
 */
export class AuthError extends Error {
    readonly code: AuthErrorCode;
    readonly data?: AuthVerificationRequiredErrorData | undefined;

    constructor(code: 'verificationRequired', options: SetRequired<AuthErrorOptions, 'data'>);
    constructor(code: ExcludeStrict<AuthErrorCode, 'verificationRequired'>, options?: ErrorOptions);
    constructor(code: AuthErrorCode, options?: AuthErrorOptions) {
        super(code, options);
        this.code = code;
        this.data = options?.data;
        this.name = 'AuthError';
    }
}
