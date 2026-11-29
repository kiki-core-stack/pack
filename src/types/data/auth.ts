import type { BaseMongooseModelData } from '@kikiutils/mongoose/types/data';
import type { UnknownRecord } from 'type-fest';

import type { AuthEventType } from '../../constants/auth';
import type {
    AuthFactor,
    AuthSecondFactor,
} from '../auth';

export type AuthLoginResultData =
  | {
      /**
       * A restricted session can only bind a second factor; a normal session is issued after binding completes.
       */
      restricted: boolean;
      state: 'completed';
  }
  | {
      challengeId: string;
      factors: AuthSecondFactor[];
      state: 'secondFactorRequired';
  };

export interface AuthChangePasswordData {
    /**
     * Only filled when the current password is required (see `passwordChangeRequiresCurrentPassword` in the security
     * overview).
     */
    currentPassword?: string;
    newPassword: string;
}

export interface AuthEventData extends BaseMongooseModelData<true, false> {
    actorPrincipalId: string;
    actorRealm: string;
    factor?: AuthFactor;
    ip?: string;
    metadata?: UnknownRecord;
    principalId: string;
    realm: string;
    sessionId?: string;
    type: AuthEventType;
    userAgent?: string;
}

export interface AuthPasskeyData {
    createdAt: string;
    deviceType: 'multiDevice' | 'singleDevice';
    id: string;
    lastUsedAt?: string;
    name: string;
}

export interface AuthPasswordLoginData {
    account: string;
    password: string;
}

export interface AuthQrCodeLoginCreationData {
    expiresInSeconds: number;

    /**
     * Stays only on the device that created the request, used to poll for the result.
     */
    pollSecret: string;

    /**
     * Goes in the URL encoded in the QR code, for an already signed-in device to approve.
     */
    qrToken: string;
}

/**
 * Requester information shown after an already signed-in device scans the code.
 */
export interface AuthQrCodeLoginInfoData {
    createdAt: string;
    ip?: string;

    /**
     * Whether high-risk operation verification is required before approval.
     */
    requiresVerification: boolean;
    userAgent?: string;
}

/**
 * Recovery codes exist only when the first second factor is bound; the plaintext is returned only this once.
 */
export interface AuthRecoveryCodesData {
    recoveryCodes?: string[];
}

export interface AuthSecurityOverviewData {
    /**
     * Whether the account has a password set; accounts registered with an external identity may not.
     */
    hasPassword: boolean;
    passkeys: AuthPasskeyData[];

    /**
     * Whether changing the password requires entering the current password; otherwise only high-risk operation
     * verification is needed.
     */
    passwordChangeRequiresCurrentPassword: boolean;
    qrCodeLoginEnabled: boolean;
    recoveryCodesRemaining: number;
    totpConfirmedAt?: string;
    twoFactor: {
        /**
         * Whether the account owner enabled it.
         */
        enabled: boolean;

        /**
         * Whether this account is forced by someone with administrative permission.
         */
        enforced: boolean;

        /**
         * Whether platform settings force it for all accounts.
         */
        required: boolean;
    };

    /**
     * Present only when the realm supports passkeys.
     */
    webauthn?: {
        rpId: string;

        /**
         * Returned only in the owner's own overview when the account setting exists, so the frontend can use the
         * WebAuthn Signal API to tell password managers which passkeys are still valid.
         */
        userHandle?: string;
    };
}

export interface AuthSentCodeData {
    /**
     * Masked recipient address, present only when the realm provides one.
     */
    destinationHint?: string;
}

export interface AuthSessionData {
    approvedBySessionId?: string;
    createdAt: string;
    current: boolean;
    factors: AuthFactor[];
    id: string;
    ip?: string;
    lastActiveAt: string;
    userAgent?: string;
}

export interface AuthTotpSetupData {
    challengeId: string;
    secret: string;

    /**
     * `otpauth://` URL for an authenticator to scan.
     */
    uri: string;
}
