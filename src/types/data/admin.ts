import type { BaseMongooseModelData } from '@kikiutils/mongoose/types/data';

import type { AdminLogMetadataVariant } from '../admin';

import type { WithAdminAuditData } from './';

export type AdminLogData = AdminLogBaseData & AdminLogMetadataVariant;

export interface AdminData extends BaseMongooseModelData {
    account: string;
    email?: string | undefined;
    enabled: boolean;
    isSuperAdmin: boolean;
    password?: string;
    roles: Array<Partial<AdminRoleData>>;
}

export interface AdminLogBaseData extends BaseMongooseModelData<true, false> {
    admin: Partial<AdminData>;
    ip?: string | undefined;
    note?: string | undefined;
}

export interface AdminRoleData extends BaseMongooseModelData, WithAdminAuditData {
    name: string;
    permissions: string[];
}
