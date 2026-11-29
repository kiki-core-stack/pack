import type { Types } from 'mongoose';
import type { UnknownRecord } from 'type-fest';

import type { AuthEventType } from '../../constants/auth';
import type { AuthFactor } from '../../types/auth';

/**
 * Messages the realm delivers to the account:
 *
 * - `verification`: a six-digit code for high-risk operation verification, entered by the user.
 * - `passwordReset`: a token for password reset while not logged in, placed in the link to the frontend reset password
 *   page (preferably in the fragment).
 */
export type AuthMessage =
  | {
      code: string;
      purpose: 'verification';
  }
  | {
      purpose: 'passwordReset';
      token: string;
  };

export type AuthOperationContext = Pick<RecordAuthEventInput, 'actor' | 'request' | 'sessionId'>;

export interface AuthPrincipal {
    _id: Types.ObjectId;
}

/**
 * Auth event passed to the realm `onEvent`.
 */
export interface AuthRealmEvent extends RecordAuthEventInput {
    realm: string;
}

/**
 * Information about the requesting client; the IP comes from the backend's trusted proxy settings.
 */
export interface AuthRequestInfo {
    ip?: string;
    userAgent?: string;
}

export interface AuthSession extends StoredAuthSession {
    id: string;
    principalId: string;
}

export interface RecordAuthEventInput {
    /**
     * The operator; defaults to the account owner when not provided.
     */
    actor?: {
        principalId: string;
        realm: string;
    };
    factor?: AuthFactor;
    metadata?: UnknownRecord;
    principalId: string;
    request?: AuthRequestInfo;
    sessionId?: string;
    type: AuthEventType;
}

/**
 * Session content stored in Redis; immutable after creation except `lastActiveAt` and `idleTimeoutSeconds`. All times
 * are millisecond timestamps.
 */
export interface StoredAuthSession {
    /**
     * Session ID of the approver during QR code login.
     */
    approvedBySessionId?: string;
    createdAt: number;
    factors: AuthFactor[];
    generation: number;

    /**
     * The idle timeout used at the last write; the key's TTL is computed from it, so after the setting is raised the
     * session must still be extended within this time.
     */
    idleTimeoutSeconds: number;
    ip?: string;
    lastActiveAt: number;

    /**
     * A restricted session can only call APIs that bind factors.
     */
    restricted: boolean;
    secretHash: string;
    userAgent?: string;
}
