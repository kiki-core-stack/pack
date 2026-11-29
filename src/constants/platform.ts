import type {
    PlatformAuthConfig,
    PlatformConfigByScope,
} from '../types/platform';

export enum PlatformIpAccessPolicyCheckReason {
    Allowed = 0,
    AllowlistMiss = 5,
    BlacklistMatch = 4,
    Disabled = 1,
    InvalidIp = 3,
    NoApplicablePolicy = 2,
}

export enum PlatformIpAccessPolicyMode {
    Allowlist = 0,
    Blacklist = 1,
}

export enum PlatformScope {
    AdminManagement = 1,
    System = 0,

    // Values below 1000 are reserved for upstream shared base types.
    // Downstream projects must assign project-specific values starting at 1000.
}

/**
 * Default auth policy for admin-type entry points; reuse it when downstream adds admin-type scopes.
 */
export const defaultManagementPlatformAuthConfig: Readonly<PlatformAuthConfig> = {
    maxSessions: null,
    qrCodeLoginApprovalRequiresVerification: true,
    qrCodeLoginEnabled: false,
    session: {
        absoluteTimeoutSeconds: 3 * 86400,
        idleTimeoutSeconds: 4 * 3600,
    },
    twoFactorRequired: false,
};

/**
 * Default auth policy for frontend user entry points; used by downstream frontend scopes.
 */
export const defaultUserPlatformAuthConfig: Readonly<PlatformAuthConfig> = {
    maxSessions: null,
    qrCodeLoginApprovalRequiresVerification: false,
    qrCodeLoginEnabled: false,
    session: {
        absoluteTimeoutSeconds: 60 * 86400,
        idleTimeoutSeconds: 30 * 86400,
    },
    twoFactorRequired: false,
};

export const defaultPlatformConfigs: Readonly<PlatformConfigByScope> = {
    [PlatformScope.AdminManagement]: { auth: defaultManagementPlatformAuthConfig },
    [PlatformScope.System]: { ipAccessPolicy: { enabled: false } },
};
