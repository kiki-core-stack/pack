import { buildMongooseModel } from '@kikiutils/mongoose/builders';
import * as s from '@kikiutils/mongoose/schema-builders';
import type {
    BaseMongooseHydratedDocument,
    BaseMongoosePaginateModel,
} from '@kikiutils/mongoose/types';
import { getEnumNumberValues } from '@kikiutils/shared/enum';
import { Schema } from 'mongoose';

import { AdminLogType } from '../../constants/admin';
import * as mongooseRefSchemas from '../../schemas/mongoose/refs';
import type { AdminLogMetadataVariant } from '../../types/admin';
import type { SmartDataToBaseMongooseDocType } from '../../types/data';
import type { AdminLogBaseData } from '../../types/data/admin';

export type AdminLog = AdminLogMetadataVariant & SmartDataToBaseMongooseDocType<AdminLogBaseData, 'admin'>;
export type AdminLogDocument = BaseMongooseHydratedDocument<AdminLog>;
type AdminLogModel = BaseMongoosePaginateModel<AdminLog>;

const schema = new Schema<AdminLog, AdminLogModel>(
    {
        admin: mongooseRefSchemas.admin().required(),
        ip: s.string().trim().optional(),
        metadata: s.mixed().optional(),
        note: s.string().trim().optional(),
        type: s.number().enum(getEnumNumberValues(AdminLogType)).required(),
    },
    {
        timestamps: {
            createdAt: true,
            updatedAt: false,
        },
    },
);

export const AdminLogModel = buildMongooseModel<AdminLog, AdminLogModel>('admin.logs', 'AdminLog', schema);
