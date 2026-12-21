import { buildMongooseModel } from '@kikiutils/mongoose/builders';
import * as s from '@kikiutils/mongoose/schema-builders';
import type {
    BaseMongooseHydratedDocument,
    BaseMongoosePaginateModel,
} from '@kikiutils/mongoose/types';
import type { Types } from 'mongoose';
import { Schema } from 'mongoose';
import type { SetFieldType } from 'type-fest';

import type { PasswordHash } from '../../libs/password-hash';
import { isPasswordHash } from '../../libs/password-hash';
import * as mongooseRefSchemas from '../../schemas/mongoose/refs';
import type { SmartDataToBaseMongooseDocType } from '../../types/data';
import type { AdminData } from '../../types/data/admin';

export type Admin = SmartDataToBaseMongooseDocType<SetFieldType<AdminData, 'roles', Types.ObjectId[]>>;
export type AdminDocument = BaseMongooseHydratedDocument<Admin, AdminMethodsAndOverrides>;
type AdminModel = BaseMongoosePaginateModel<Admin, AdminMethodsAndOverrides>;

interface AdminMethodsAndOverrides {
    password: PasswordHash;
}

const schema = new Schema<Admin, AdminModel, AdminMethodsAndOverrides>({
    account: s.string().maxlength(64).trim().unique().required(),
    email: s.string().lowercase().trim().optional(),
    enabled: s.boolean().default(false).required(),
    isSuperAdmin: s.boolean().default(false).required(),
    password: s.string().private().validate((value) => value !== null && isPasswordHash(value)).required(),
    roles: s.array(mongooseRefSchemas.adminRole().required()).required(),
});

export const AdminModel = buildMongooseModel<Admin, AdminModel, AdminMethodsAndOverrides>(
    'admin.admins',
    'Admin',
    schema,
);
