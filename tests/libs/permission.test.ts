import {
    describe,
    expectTypeOf,
    it,
} from 'vitest';

import {
    definePermissions,
    expandPermissionRequirements,
    hasPermission,
} from '../../src/libs/permission';

const catalog = definePermissions({
    admin: {
        children: {
            create: {},
            role: {
                children: {
                    list: {},
                    update: {},
                },
            },
        },
    },
    log: { children: { list: {} } },
});

describe.concurrent('definePermissions', () => {
    it('should expose typed keys, groups and a key map', ({ expect }) => {
        expect(catalog.keys).toStrictEqual([
            'admin.create',
            'admin.role.list',
            'admin.role.update',
            'log.list',
        ]);

        expect(catalog.groups).toStrictEqual([
            'admin',
            'admin.role',
            'log',
        ]);

        expect(catalog.permissions.admin.role.list).toBe('admin.role.list');
        expectTypeOf(catalog.keys).toEqualTypeOf<ReadonlyArray<'admin.create' | 'admin.role.list' | 'admin.role.update' | 'log.list'>>();
        expectTypeOf(catalog.groups).toEqualTypeOf<ReadonlyArray<'admin' | 'admin.role' | 'log'>>();
        expectTypeOf(catalog.permissions.admin.role.list).toEqualTypeOf<'admin.role.list'>();
    });

    it('should resolve sibling, cross-node and indirect requirements', ({ expect }) => {
        const { requirements } = definePermissions({
            admin: {
                children: {
                    create: {
                        requires: [
                            'update',
                            'log.list',
                        ],
                    },
                    list: {},
                    update: { requires: ['list'] },
                },
            },
            log: { children: { list: {} } },
        });

        expect(requirements).toStrictEqual({
            'admin.create': [
                'admin.list',
                'admin.update',
                'log.list',
            ],
            'admin.update': ['admin.list'],
        });

        expect(expandPermissionRequirements(requirements, ['admin.update']).toSorted()).toStrictEqual([
            'admin.list',
            'admin.update',
        ]);
    });

    it('should resolve cyclic requirements without including the key itself', ({ expect }) => {
        const { requirements } = definePermissions({
            a: {
                children: {
                    x: { requires: ['y'] },
                    y: { requires: ['z'] },
                    z: { requires: ['x'] },
                },
            },
        });

        expect(requirements).toStrictEqual({
            'a.x': [
                'a.y',
                'a.z',
            ],
            'a.y': [
                'a.x',
                'a.z',
            ],
            'a.z': [
                'a.x',
                'a.y',
            ],
        });
    });

    it('should reject invalid definitions', ({ expect }) => {
        expect(() => definePermissions({ 'a.b': {} })).toThrow('Invalid permission name');
        expect(() => definePermissions({ admin: { children: {} } })).toThrow('has no children');

        expect(() => definePermissions({ admin: { children: { create: { requires: ['list'] } } } })).toThrow('requires unknown permission "admin.list"');
        expect(() => definePermissions({ admin: { children: { list: { requires: ['admin.list'] } } } })).toThrow('"admin.list" requires itself');
    });
});

describe.concurrent('hasPermission', () => {
    const granted = {
        permissions: ['admin.role.list'],
        unrestricted: false,
    };

    it('should match exact keys and any-of lists', ({ expect }) => {
        expect(hasPermission(granted, 'admin.role.list')).toBe(true);
        expect(hasPermission(granted, 'admin.create')).toBe(false);
        expect(hasPermission(
            granted,
            [
                'admin.create',
                'admin.role.list',
            ],
        )).toBe(true);
    });

    it('should match group wildcards by prefix only', ({ expect }) => {
        expect(hasPermission(granted, 'admin.*')).toBe(true);
        expect(hasPermission(granted, 'admin.role.*')).toBe(true);
        expect(hasPermission(granted, 'adm.*')).toBe(false);
        expect(hasPermission(granted, 'log.*')).toBe(false);
    });

    it('should subtract exclusions from the matching patterns', ({ expect }) => {
        const catHouse = {
            permissions: [
                'catHouse.group.list',
                'catHouse.job.list',
            ],
            unrestricted: false,
        };

        const requirement = [
            'catHouse.*',
            '!catHouse.group.*',
            '!catHouse.job.*',
        ];

        expect(hasPermission(catHouse, requirement)).toBe(false);
        expect(hasPermission(
            {
                ...catHouse,
                permissions: [
                    ...catHouse.permissions,
                    'catHouse.list',
                ],
            },
            requirement,
        ))
            .toBe(true);

        expect(hasPermission(catHouse, '!catHouse.group.*')).toBe(true);
        expect(hasPermission(
            {
                ...catHouse,
                permissions: ['catHouse.group.list'],
            },
            '!catHouse.group.*',
        )).toBe(false);
    });

    it('should pass any non-empty requirement when unrestricted', ({ expect }) => {
        expect(hasPermission(
            {
                permissions: [],
                unrestricted: true,
            },
            'anything',
        )).toBe(true);

        expect(hasPermission(
            {
                ...granted,
                unrestricted: true,
            },
            [],
        )).toBe(false);
    });
});
