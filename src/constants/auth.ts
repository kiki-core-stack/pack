export enum AuthEventType {
    AllSessionsRevoked = 0,
    LoginFailure = 1,
    LoginSuccess = 2,
    Logout = 3,
    OtherSessionsRevoked = 19,
    PasskeyAdded = 4,
    PasskeyRemoved = 5,
    PasswordChanged = 6,
    PasswordReset = 20,
    QrCodeLoginApproved = 7,
    QrCodeLoginRejected = 8,
    RateLimited = 9,
    RecoveryCodesRegenerated = 10,
    SessionRevoked = 11,
    TotpAdded = 12,
    TotpRemoved = 13,
    TwoFactorDisabled = 14,
    TwoFactorEnabled = 15,
    TwoFactorEnforcementChanged = 16,
    TwoFactorReset = 17,
    VerificationFailure = 18,
}

export const authVerificationHeaderName = 'x-auth-verification';

/**
 * Factors used for sign-in or high-risk operation verification. `code` is a one-time code sent by the realm;
 * `external` is an identity verified externally (e.g. OAuth).
 */
export const authFactors = [
    'code',
    'external',
    'passkey',
    'password',
    'recoveryCode',
    'totp',
] as const;

export const authSecondFactors = [
    'passkey',
    'recoveryCode',
    'totp',
] as const;

/**
 * Built-in operation names that require high-risk operation verification; clients use them to obtain a one-time
 * credential.
 */
export const authVerificationOperations = {
    addFactor: 'auth.addFactor',
    approveQrCodeLogin: 'auth.approveQrCodeLogin',
    changePassword: 'auth.changePassword',
    disableTwoFactor: 'auth.disableTwoFactor',
    manageTwoFactor: 'auth.manageTwoFactor',
    regenerateRecoveryCodes: 'auth.regenerateRecoveryCodes',
    removeFactor: 'auth.removeFactor',
    resetPassword: 'auth.resetPassword',
} as const;
