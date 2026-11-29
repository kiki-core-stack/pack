import { buildMongooseModel } from '@kikiutils/mongoose/builders';
import * as s from '@kikiutils/mongoose/schema-builders';
import type {
    BaseMongooseHydratedDocument,
    BaseMongoosePaginateModel,
} from '@kikiutils/mongoose/types';
import { EnhancedDate } from '@kikiutils/shared/classes/enhanced-date';
import { getEnumNumberValues } from '@kikiutils/shared/enum';
import { Schema } from 'mongoose';

import { JobType } from '../../constants/job';
import type { SmartDataToBaseMongooseDocType } from '../../types/data';
import type { JobOutboxEventBaseData } from '../../types/data/job';
import type { JobOutboxEventPayloadVariant } from '../../types/job';

export type JobOutboxEvent =
  & JobOutboxEventPayloadVariant
  & SmartDataToBaseMongooseDocType<JobOutboxEventBaseData, never, 'nextPublishAt' | 'publishLeaseUntil'>;

export type JobOutboxEventDocument = BaseMongooseHydratedDocument<JobOutboxEvent>;
type JobOutboxEventModel = BaseMongoosePaginateModel<JobOutboxEvent>;

const schema = new Schema<JobOutboxEvent, JobOutboxEventModel>({
    nextPublishAt: s.date().default(() => new EnhancedDate()).required(),
    payload: s.mixed().required(),
    publishAttemptCount: s.int32().default(0).min(0).required(),
    publishClaimId: s.string().trim().optional(),
    publishLeaseUntil: s.date().optional(),
    type: s.number().enum(getEnumNumberValues(JobType)).required(),
});

schema.index({
    nextPublishAt: 1,
    publishLeaseUntil: 1,
    _id: 1,
});

export const JobOutboxEventModel = buildMongooseModel<JobOutboxEvent, JobOutboxEventModel>(
    'job.outbox_events',
    'JobOutboxEvent',
    schema,
);
