import { isIP } from 'node:net';

import ipaddr from 'ipaddr.js';

import {
    PlatformIpAccessPolicyCheckReason,
    PlatformIpAccessPolicyMode,
    PlatformScope,
} from '../../constants/platform';
import { PlatformIpAccessPolicyModel } from '../../models/platform/ip-access-policy';
import type { IpAddressRange } from '../../types/ip';
import type {
    CompiledPlatformIpAccessPolicy,
    CompiledPlatformIpAccessPolicySnapshot,
    PlatformIpAccessPolicyCheckResult,
} from '../../types/platform';
import { VersionedCache } from '../redis/versioned-cache';

import {
    getUncachedPlatformConfig,
    platformConfigCache,
} from './_internals/config';

const ipv4MappedIpv6AddressRange: IpAddressRange = {
    end: 0xFFFFFFFFFFFFn,
    start: 0xFFFF00000000n,
};

/**
 * The rule switch is stored in the System settings, so this depends on that setting's version.
 */
const platformIpAccessPolicySnapshotCache = new VersionedCache({
    dependsOn: [platformConfigCache.asDependency(PlatformScope.System)],
    failureTtlSeconds: 3,
    load: loadCompiledPlatformIpAccessPolicySnapshot,
    local: {
        maxAgeSeconds: 60,
        revalidateIntervalSeconds: 1,
    },
    name: 'platform:ipAccessPolicy:snapshot',
});

/**
 * Denied if any applicable blacklist matches or whitelist does not match; `PlatformScope.System` rules are always
 * checked.
 * `principalId` must come from an identity already verified by that entry point; when omitted, rules for specific
 * accounts are not matched, so check again with `principalId` once the identity is confirmed.
 * Throws when rules fail to load; the failure result is cached briefly.
 */
export async function checkPlatformIpAccessPolicy(
    ip: null | string | undefined,
    scope = PlatformScope.System,
    principalId?: string,
): Promise<PlatformIpAccessPolicyCheckResult> {
    if (principalId !== undefined && scope === PlatformScope.System) {
        throw new Error('A principal ID requires a non-system IP access policy scope');
    }

    const snapshot = await platformIpAccessPolicySnapshotCache.get();
    if (!snapshot.enabled) {
        return {
            allowed: true,
            reason: PlatformIpAccessPolicyCheckReason.Disabled,
        };
    }

    const targetKeys = [getPlatformIpAccessPolicyTargetKey(PlatformScope.System)];
    if (scope !== PlatformScope.System) {
        targetKeys.push(getPlatformIpAccessPolicyTargetKey(scope));
        if (principalId !== undefined) targetKeys.push(getPlatformIpAccessPolicyTargetKey(scope, principalId));
    }

    const applicablePolicies = new Set<CompiledPlatformIpAccessPolicy>();
    for (const key of targetKeys) {
        for (const policy of snapshot.targetKeyToPlatformIpAccessPoliciesMap.get(key) ?? []) {
            applicablePolicies.add(policy);
        }
    }

    if (!applicablePolicies.size) {
        return {
            allowed: true,
            reason: PlatformIpAccessPolicyCheckReason.NoApplicablePolicy,
        };
    }

    const address = parseIpAddress(ip);
    if (!address) {
        return {
            allowed: false,
            reason: PlatformIpAccessPolicyCheckReason.InvalidIp,
        };
    }

    const value = getIpAddressValue(address);
    const version = address.kind();
    for (const policy of applicablePolicies) {
        const matches = matchesIpAddressRanges(value, policy.ranges[version]);
        if (policy.mode === PlatformIpAccessPolicyMode.Blacklist) {
            if (matches) {
                return {
                    allowed: false,
                    policyId: policy.id,
                    reason: PlatformIpAccessPolicyCheckReason.BlacklistMatch,
                };
            }
        } else if (!matches) {
            return {
                allowed: false,
                policyId: policy.id,
                reason: PlatformIpAccessPolicyCheckReason.AllowlistMiss,
            };
        }
    }

    return {
        allowed: true,
        reason: PlatformIpAccessPolicyCheckReason.Allowed,
    };
}

/**
 * Other instances apply it after about 1 second at most.
 */
export async function clearPlatformIpAccessPolicyCache() {
    await platformIpAccessPolicySnapshotCache.invalidate();
}

function getIpAddressValue(address: ipaddr.IPv4 | ipaddr.IPv6) {
    let value = 0n;
    for (const byte of address.toByteArray()) value = value << 8n | BigInt(byte);
    return value;
}

function getPlatformIpAccessPolicyTargetKey(scope: PlatformScope, principalId?: string) {
    return principalId === undefined ? `${scope}` : `${scope}:${principalId}`;
}

/**
 * Reads the System settings directly from the database, to avoid a local settings cache that has not been revalidated
 * yet.
 */
async function loadCompiledPlatformIpAccessPolicySnapshot(): Promise<CompiledPlatformIpAccessPolicySnapshot> {
    const targetKeyToPlatformIpAccessPoliciesMap = new Map<string, CompiledPlatformIpAccessPolicy[]>();
    const platformConfig = await getUncachedPlatformConfig(PlatformScope.System);
    if (!platformConfig.ipAccessPolicy.enabled) {
        return {
            enabled: false,
            targetKeyToPlatformIpAccessPoliciesMap,
        };
    }

    const policies = await PlatformIpAccessPolicyModel
        .find({ enabled: true })
        .select('_id ipEntries mode targets')
        .lean();

    for (const policy of policies) {
        const id = policy._id.toHexString();
        if (!policy.ipEntries.length || !policy.targets.length) {
            throw new Error(`IP access policy ${id} requires IP entries and targets`);
        }

        const ranges: CompiledPlatformIpAccessPolicy['ranges'] = {
            ipv4: [],
            ipv6: [],
        };

        for (const entry of policy.ipEntries) {
            const [address, prefix] = entry.includes('/')
                ? ipaddr.parseCIDR(entry)
                : [
                    ipaddr.parse(entry),
                    entry.includes(':') ? 128 : 32,
                ] as const;

            const version = address.kind();
            const hostBits = BigInt((version === 'ipv4' ? 32 : 128) - prefix);
            const start = getIpAddressValue(address) >> hostBits << hostBits;
            const end = start + (1n << hostBits) - 1n;
            ranges[version].push({
                end,
                start,
            });

            // IPv4-mapped IPv6 addresses are converted to IPv4 during checks, so the intersection of an IPv6 range and
            // the IPv4-mapped block is stored separately as an IPv4 range.
            if (version === 'ipv6' && start <= ipv4MappedIpv6AddressRange.end && end >= ipv4MappedIpv6AddressRange.start) {
                const mappedStart = start > ipv4MappedIpv6AddressRange.start ? start : ipv4MappedIpv6AddressRange.start;
                const mappedEnd = end < ipv4MappedIpv6AddressRange.end ? end : ipv4MappedIpv6AddressRange.end;
                ranges.ipv4.push({
                    end: mappedEnd - ipv4MappedIpv6AddressRange.start,
                    start: mappedStart - ipv4MappedIpv6AddressRange.start,
                });
            }
        }

        const compiledPolicy: CompiledPlatformIpAccessPolicy = {
            id,
            mode: policy.mode,
            ranges: {
                ipv4: mergeIpAddressRanges(ranges.ipv4),
                ipv6: mergeIpAddressRanges(ranges.ipv6),
            },
        };

        const targetKeys = new Set<string>();
        for (const { principalIds, scope } of policy.targets) {
            if (principalIds === null) targetKeys.add(getPlatformIpAccessPolicyTargetKey(scope));
            else {
                if (scope === PlatformScope.System) {
                    throw new Error(`Principal IDs with system scope in IP access policy ${id}`);
                }

                if (!principalIds.length) throw new Error(`Empty principal IDs in IP access policy ${id}`);
                for (const principalId of principalIds) {
                    targetKeys.add(getPlatformIpAccessPolicyTargetKey(scope, principalId.toHexString()));
                }
            }
        }

        for (const key of targetKeys) {
            const targetPolicies = targetKeyToPlatformIpAccessPoliciesMap.get(key);
            if (targetPolicies) targetPolicies.push(compiledPolicy);
            else targetKeyToPlatformIpAccessPoliciesMap.set(key, [compiledPolicy]);
        }
    }

    return {
        enabled: true,
        targetKeyToPlatformIpAccessPoliciesMap,
    };
}

function matchesIpAddressRanges(value: bigint, ranges: readonly IpAddressRange[]) {
    let low = 0;
    let high = ranges.length - 1;
    while (low <= high) {
        const middle = (low + high) >>> 1;
        const range = ranges[middle]!;
        if (value < range.start) high = middle - 1;
        else if (value > range.end) low = middle + 1;
        else return true;
    }

    return false;
}

function mergeIpAddressRanges(ranges: IpAddressRange[]) {
    ranges.sort((left, right) => left.start < right.start ? -1 : left.start > right.start ? 1 : 0);
    const merged: IpAddressRange[] = [];
    for (const range of ranges) {
        const previous = merged.at(-1);
        if (previous && range.start <= previous.end + 1n) {
            if (range.end > previous.end) previous.end = range.end;
        } else merged.push(range);
    }

    return merged;
}

/**
 * Only standard notation is accepted (strict `node:net` check); IPv6 with a zone ID is rejected; IPv4-mapped IPv6 is
 * converted to IPv4.
 */
function parseIpAddress(ip: null | string | undefined) {
    if (!ip) return;
    switch (isIP(ip)) {
        case 4: return ipaddr.IPv4.parse(ip);
        case 6: return ip.includes('%') ? undefined : ipaddr.process(ip);
    }
}
