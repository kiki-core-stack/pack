import { buildMongooseModel } from '@kikiutils/mongoose/builders';
import * as s from '@kikiutils/mongoose/schema-builders';
import type {
    BaseMongooseHydratedDocument,
    BaseMongoosePaginateModel,
} from '@kikiutils/mongoose/types';
import { Schema } from 'mongoose';

import type { SmartDataToBaseMongooseDocType } from '../../types/data';
import type { CoreCounterData } from '../../types/data/core';

export type CoreCounter = SmartDataToBaseMongooseDocType<CoreCounterData>;
export type CoreCounterDocument = BaseMongooseHydratedDocument<CoreCounter>;
type CoreCounterModel = BaseMongoosePaginateModel<CoreCounter>;

const schema = new Schema<CoreCounter, CoreCounterModel>({
    _id: s.number().required(),
    seq: s.int32().default(0).min(0).required(),
});

export const CoreCounterModel = buildMongooseModel<CoreCounter, CoreCounterModel>(
    'core.counters',
    'CoreCounter',
    schema,
);
