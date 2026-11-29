import { buildMongooseModel } from '@kikiutils/mongoose/builders';
import * as s from '@kikiutils/mongoose/schema-builders';
import type {
    BaseMongooseHydratedDocument,
    BaseMongoosePaginateModel,
} from '@kikiutils/mongoose/types';
import { getEnumNumberValues } from '@kikiutils/shared/enum';
import type { Types } from 'mongoose';
import { Schema } from 'mongoose';
import type { SetFieldType } from 'type-fest';

import {
    PlatformIpAccessPolicyMode,
    PlatformScope,
} from '../../constants/platform';
import * as mongooseRefSchemas from '../../schemas/mongoose/refs';
import type { SmartDataToBaseMongooseDocType } from '../../types/data';
import type { PlatformIpAccessPolicyData } from '../../types/data/platform';
import { AdminModel } from '../admin';

export type PlatformIpAccessPolicy = SmartDataToBaseMongooseDocType<
    SetFieldType<
        PlatformIpAccessPolicyData,
        'targets',
        Array<SetFieldType<PlatformIpAccessPolicyData['targets'][number], 'principalIds', null | Types.ObjectId[]>>
    >
>;

export type PlatformIpAccessPolicyDocument = BaseMongooseHydratedDocument<PlatformIpAccessPolicy>;
type PlatformIpAccessPolicyModel = BaseMongoosePaginateModel<PlatformIpAccessPolicy>;

// Entry points that can target specific accounts, and their account models; unlisted entry points can only set rules
// for the whole entry point.
const platformIpAccessPolicyScopeToPrincipalModelNameMap: Partial<Record<PlatformScope, string>> = {
    [PlatformScope.AdminManagement]: AdminModel.modelName,

    // Downstream projects scopes
};

const schema = new Schema<PlatformIpAccessPolicy, PlatformIpAccessPolicyModel>({
    createdByAdmin: mongooseRefSchemas.admin().required(),
    editedByAdmin: mongooseRefSchemas.admin().optional(),
    enabled: s.boolean().default(false).required(),
    ipEntries: {
        required: true,
        type: [s.string().trim().required()],
    },
    mode: s.number().enum(getEnumNumberValues(PlatformIpAccessPolicyMode)).required(),
    name: s.string().maxlength(64).trim().required(),
    note: s.string().trim().optional(),
    targets: {
        required: true,
        type: [
            {
                principalIds: {
                    default: null,
                    ref(this: PlatformIpAccessPolicy['targets'][number]) {
                        if (!this.principalIds?.length) return;
                        const modelName = platformIpAccessPolicyScopeToPrincipalModelNameMap[this.scope];
                        if (!modelName) throw new Error(`IP access policy scope ${this.scope} has no principal model`);
                        return modelName;
                    },
                    type: [s.objectId().required()],
                },
                scope: s.number().enum(getEnumNumberValues(PlatformScope)).required(),
            },
        ],
    },
});

export const PlatformIpAccessPolicyModel = buildMongooseModel<PlatformIpAccessPolicy, PlatformIpAccessPolicyModel>(
    'platform.ip_access_policies',
    'PlatformIpAccessPolicy',
    schema,
);
