import { buildMongooseModel } from '@kikiutils/mongoose/builders';
import * as s from '@kikiutils/mongoose/schema-builders';
import type {
    BaseMongooseHydratedDocument,
    BaseMongoosePaginateModel,
} from '@kikiutils/mongoose/types';
import { getEnumNumberValues } from '@kikiutils/shared/enum';
import { Schema } from 'mongoose';

import {
    AuthEventType,
    authFactors,
} from '../../constants/auth';
import type { SmartDataToBaseMongooseDocType } from '../../types/data';
import type { AuthEventData } from '../../types/data/auth';

export type AuthEvent = SmartDataToBaseMongooseDocType<AuthEventData, 'actorPrincipalId' | 'principalId'>;
export type AuthEventDocument = BaseMongooseHydratedDocument<AuthEvent>;
type AuthEventModel = BaseMongoosePaginateModel<AuthEvent>;

const schema = new Schema<AuthEvent, AuthEventModel>(
    {
        actorPrincipalId: s.objectId().required(),
        actorRealm: s.string().trim().required(),
        factor: s.string().enum(authFactors).optional(),
        ip: s.string().trim().optional(),
        metadata: s.mixed().optional(),
        principalId: s.objectId().required(),
        realm: s.string().trim().required(),
        sessionId: s.string().trim().optional(),
        type: s.number().enum(getEnumNumberValues(AuthEventType)).required(),
        userAgent: s.string().trim().optional(),
    },
    {
        timestamps: {
            createdAt: true,
            updatedAt: false,
        },
    },
);

schema.index({ createdAt: 1 }, { expireAfterSeconds: 180 * 86400 });

// pack provides no list route: backends query with their own pagination and must always filter by `realm` and `principalId`.
export const AuthEventModel = buildMongooseModel<AuthEvent, AuthEventModel>('auth.events', 'AuthEvent', schema);
