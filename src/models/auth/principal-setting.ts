import { buildMongooseModel } from '@kikiutils/mongoose/builders';
import * as s from '@kikiutils/mongoose/schema-builders';
import type {
    BaseMongooseHydratedDocument,
    BaseMongoosePaginateModel,
} from '@kikiutils/mongoose/types';
import type { Types } from 'mongoose';
import { Schema } from 'mongoose';

export type AuthPrincipalSettingDocument = BaseMongooseHydratedDocument<AuthPrincipalSetting>;
type AuthPrincipalSettingModel = BaseMongoosePaginateModel<AuthPrincipalSetting>;

export interface AuthPrincipalSetting {
    _id: Types.ObjectId;
    createdAt: Date;
    passkeys: AuthPrincipalSettingPasskey[];
    principalId: Types.ObjectId;
    realm: string;
    recoveryCodes: AuthPrincipalSettingRecoveryCode[];

    /**
     * Incremented on every change to which factors exist or whether they are enabled or enforced; used as the update
     * condition of `mutateAuthPrincipalSetting`.
     */
    revision: number;
    totp?: AuthPrincipalSettingTotp;

    /**
     * Whether the account owner enabled two-factor authentication; can only be true when at least one second factor is
     * bound.
     */
    twoFactorEnabled: boolean;

    /**
     * Whether this account is forced to use two-factor authentication by someone with administrative permission.
     */
    twoFactorEnforced: boolean;
    updatedAt: Date;

    /**
     * A random value (base64url) per account; `principalId` is not used directly.
     */
    webauthnUserHandle: string;
}

export interface AuthPrincipalSettingPasskey {
    aaguid: string;

    /**
     * Not checked when both the old and new values are 0 (the counter of a synced passkey is always 0).
     */
    counter: number;
    createdAt: Date;

    /**
     * Credential ID (base64url).
     */
    credentialId: string;
    deviceType: 'multiDevice' | 'singleDevice';
    lastUsedAt?: Date;
    name: string;

    /**
     * Public key (base64url).
     */
    publicKey: string;
    transports: string[];
}

export interface AuthPrincipalSettingRecoveryCode {
    /**
     * SHA-256 of the recovery code.
     */
    hash: string;
    usedAt?: Date;
}

export interface AuthPrincipalSettingTotp {
    confirmedAt: Date;

    /**
     * Time step of the last successful verification; codes from the same or an earlier step are always rejected.
     */
    lastUsedStep: number;

    /**
     * Encrypted secret (see `libs/auth/secret-encryption`).
     */
    secret: string;
}

const schema = new Schema<AuthPrincipalSetting, AuthPrincipalSettingModel>({
    passkeys: {
        default: () => [],
        required: true,
        type: [
            {
                _id: false,
                aaguid: s.string().required(),
                counter: s.number().min(0).required(),
                createdAt: s.date().required(),
                credentialId: s.string().required(),
                deviceType: s.string().enum([
                    'multiDevice',
                    'singleDevice',
                ]).required(),
                lastUsedAt: s.date().optional(),
                name: s.string().maxlength(64).trim().required(),
                publicKey: s.string().required(),
                transports: {
                    default: () => [],
                    required: true,
                    type: [s.string().required()],
                },
            },
        ],
    },
    principalId: s.objectId().immutable().required(),
    realm: s.string().immutable().required(),
    recoveryCodes: {
        default: () => [],
        required: true,
        type: [
            {
                _id: false,
                hash: s.string().required(),
                usedAt: s.date().optional(),
            },
        ],
    },
    revision: s.number().default(0).required(),
    totp: {
        required: false,
        type: {
            _id: false,
            confirmedAt: s.date().required(),
            lastUsedStep: s.number().required(),
            secret: s.string().required(),
        },
    },
    twoFactorEnabled: s.boolean().default(false).required(),
    twoFactorEnforced: s.boolean().default(false).required(),
    webauthnUserHandle: s.string().immutable().unique().required(),
});

schema.index(
    {
        realm: 1,
        principalId: 1,
    },
    { unique: true },
);

// Covers only documents that have a passkey; otherwise documents without a passkey would conflict with each other on
// null.
schema.index(
    { 'passkeys.credentialId': 1 },
    {
        partialFilterExpression: { 'passkeys.credentialId': { $exists: true } },
        unique: true,
    },
);

export const AuthPrincipalSettingModel = buildMongooseModel<AuthPrincipalSetting, AuthPrincipalSettingModel>(
    'auth.principal_settings',
    'AuthPrincipalSetting',
    schema,
);
