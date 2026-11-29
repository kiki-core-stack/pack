import type * as z from 'zod';

import type {
    PlatformIpAccessPolicyCheckReason,
    PlatformIpAccessPolicyMode,
    PlatformScope,
} from '../constants/platform';
import type {
    platformAuthConfigSchema,
    platformConfigVariants,
} from '../schemas/platform';

import type { IpAddressRange } from './ip';

import type {
    DiscriminatedFieldVariant,
    ZodSchemaMapInput,
    ZodSchemaMapOutput,
} from './';

export type PlatformAuthConfig = z.output<typeof platformAuthConfigSchema>;
export type PlatformConfigByScope = ZodSchemaMapOutput<typeof platformConfigVariants['schemas']>;
export type PlatformConfigInputByScope = ZodSchemaMapInput<typeof platformConfigVariants['schemas']>;
export type PlatformConfigVariant<S extends PlatformScope = PlatformScope> = DiscriminatedFieldVariant<
    'scope',
    'config',
    PlatformConfigByScope,
    S
>;

export type PlatformIpAccessPolicyCheckResult =
  | {
      allowed: false;
      policyId: string;
      reason: PlatformIpAccessPolicyCheckReason.AllowlistMiss | PlatformIpAccessPolicyCheckReason.BlacklistMatch;
  }
  | {
      allowed: false;
      reason: PlatformIpAccessPolicyCheckReason.InvalidIp;
  }
  | {
      allowed: true;
      reason:
        | PlatformIpAccessPolicyCheckReason.Allowed
        | PlatformIpAccessPolicyCheckReason.Disabled
        | PlatformIpAccessPolicyCheckReason.NoApplicablePolicy;
  };

/**
 * `PlatformScope.System` means all requests and cannot target accounts.
 * For other scopes, `principalIds` null means all requests of that entry point; when targeting accounts it must be a
 * non-empty array; the account model is determined by the scope (`platformIpAccessPolicyScopeToPrincipalModelNameMap`).
 */
export type PlatformIpAccessPolicyTarget =
  | {
      principalIds: null;
      scope: PlatformScope.System;
  }
  | {
      principalIds: null | string[];
      scope: Exclude<PlatformScope, PlatformScope.System>;
  };

export interface CompiledPlatformIpAccessPolicy {
    id: string;
    mode: PlatformIpAccessPolicyMode;
    ranges: { ipv4: IpAddressRange[]; ipv6: IpAddressRange[] };
}

export interface CompiledPlatformIpAccessPolicySnapshot {
    enabled: boolean;
    targetKeyToPlatformIpAccessPoliciesMap: Map<string, CompiledPlatformIpAccessPolicy[]>;
}
