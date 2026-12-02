import { buildMongooseModel } from '@kikiutils/mongoose/builders';
import * as s from '@kikiutils/mongoose/schema-builders';
import type {
    BaseMongooseHydratedDocument,
    BaseMongoosePaginateModel,
} from '@kikiutils/mongoose/types';
import { Schema } from 'mongoose';

import * as mongooseRefSchemas from '../../schemas/mongoose/refs';
import type { SmartDataToBaseMongooseDocType } from '../../types/data';
import type { AdminRoleData } from '../../types/data/admin';

export type AdminRole = SmartDataToBaseMongooseDocType<AdminRoleData>;
export type AdminRoleDocument = BaseMongooseHydratedDocument<AdminRole>;
type AdminRoleModel = BaseMongoosePaginateModel<AdminRole>;

const schema = new Schema<AdminRole, AdminRoleModel>({
    createdByAdmin: mongooseRefSchemas.admin().required(),
    editedByAdmin: mongooseRefSchemas.admin().optional(),
    name: s.string().maxlength(64).trim().unique().required(),
    permissions: s.array(s.string().trim().required()).required(),
});

export const AdminRoleModel = buildMongooseModel<AdminRole, AdminRoleModel>('admin.roles', 'AdminRole', schema);
