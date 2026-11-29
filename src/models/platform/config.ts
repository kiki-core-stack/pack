import { buildMongooseModel } from '@kikiutils/mongoose/builders';
import * as s from '@kikiutils/mongoose/schema-builders';
import type {
    BaseMongooseHydratedDocument,
    BaseMongoosePaginateModel,
} from '@kikiutils/mongoose/types';
import { getEnumNumberValues } from '@kikiutils/shared/enum';
import { Schema } from 'mongoose';

import { PlatformScope } from '../../constants/platform';
import * as mongooseRefSchemas from '../../schemas/mongoose/refs';
import type { SmartDataToBaseMongooseDocType } from '../../types/data';
import type { PlatformConfigBaseData } from '../../types/data/platform';
import type { PlatformConfigVariant } from '../../types/platform';

export type PlatformConfig = PlatformConfigVariant & SmartDataToBaseMongooseDocType<PlatformConfigBaseData>;
export type PlatformConfigDocument = BaseMongooseHydratedDocument<PlatformConfig>;
type PlatformConfigModel = BaseMongoosePaginateModel<PlatformConfig>;

const schema = new Schema<PlatformConfig, PlatformConfigModel>({
    config: s.mixed().required(),
    createdByAdmin: mongooseRefSchemas.admin().required(),
    editedByAdmin: mongooseRefSchemas.admin().optional(),
    scope: s.number().enum(getEnumNumberValues(PlatformScope)).immutable().unique().required(),
});

export const PlatformConfigModel = buildMongooseModel<PlatformConfig, PlatformConfigModel>(
    'platform.configs',
    'PlatformConfig',
    schema,
);
