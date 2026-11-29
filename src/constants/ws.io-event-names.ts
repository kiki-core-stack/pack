/**
 * The values are short wire names (the full key's capitals lowercased, followed by the first 3 base-36 chars of its
 * hash), not the `${N}.${K}` the type states.
 */
function createEnumObject<N extends string, T extends string[]>(name: N, keys: T) {
    const enumObject: Record<string, string> = {};
    new Set(keys).forEach((key) => {
        const fullKey = `${name}${key}`;
        let hash = 0;
        for (const char of fullKey) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
        enumObject[key] = `${fullKey.replaceAll(/[a-z]/g, '').toLowerCase()}${hash.toString(36).slice(0, 3)}`;
    });

    return enumObject as { [K in T[number]]: `${N}.${K}` };
}

export const ToAdminFrontend = /* @__PURE__ */ createEnumObject(
    'ToAdminFrontend',
    ['ForceLogout'] as const,
);

export const ToBackend = /* @__PURE__ */ createEnumObject(
    'ToBackend',
    [] as const,
);

export const ToManagementBackend = /* @__PURE__ */ createEnumObject(
    'ToManagementBackend',
    [] as const,
);

export const ToOpsWorkersTs = /* @__PURE__ */ createEnumObject(
    'ToOpsWorkersTs',
    [] as const,
);

export const ToServer = /* @__PURE__ */ createEnumObject(
    'ToServer',
    ['AuthSessionsRevoked'] as const,
);

export const ToServicesBackend = /* @__PURE__ */ createEnumObject(
    'ToServicesBackend',
    [] as const,
);
