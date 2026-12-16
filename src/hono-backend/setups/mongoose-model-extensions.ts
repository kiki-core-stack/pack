import { addBeforeMongooseModelBuildHook } from '@kikiutils/mongoose/options';
import type {
    BaseMongooseHydratedDocument,
    BaseMongoosePaginateModel,
} from '@kikiutils/mongoose/types';
import type { Context } from 'hono';
import type {
    MongooseUpdateQueryOptions,
    ProjectionType,
    QueryFilter,
    QueryOptions,
    Schema,
    UpdateQuery,
    UpdateWriteOpResult,
} from 'mongoose';

import * as apiErrors from '../api-errors';
import { throwApiError } from '../libs/api/error';

declare module '@kikiutils/mongoose/types' {
    interface BaseMongooseModelStatics<RawDocType, InstanceMethodsAndOverrides = object, QueryHelpers = object> {
        findByRouteIdOrThrowNotFoundError: (
            ctx: Context,
            filter?: QueryFilter<RawDocType>,
            projection?: null | ProjectionType<RawDocType>,
            options?: null | QueryOptions<RawDocType>,
        ) => Promise<BaseMongooseHydratedDocument<RawDocType, InstanceMethodsAndOverrides, QueryHelpers>>;

        /**
         * Succeeds when the document matches even if nothing changed.
         */
        updateByRouteIdOrThrowNotFoundError: (
            ctx: Context,
            update: UpdateQuery<RawDocType>,
            filter?: QueryFilter<RawDocType>,
            options?: MongooseUpdateQueryOptions<RawDocType> | null,
        ) => Promise<UpdateWriteOpResult>;
    }
}

// Import before any model is built: models built earlier lack these statics.
addBeforeMongooseModelBuildHook(
    <
        DocType,
        Model extends BaseMongoosePaginateModel<DocType, InstanceMethodsAndOverrides, QueryHelpers>,
        InstanceMethodsAndOverrides = object,
        QueryHelpers = object,
    >(schema: Schema<DocType, Model, InstanceMethodsAndOverrides, QueryHelpers>) => {
        schema.static(
            'findByRouteIdOrThrowNotFoundError',
            async function (
                ctx: Context,
                filter?: QueryFilter<DocType>,
                projection?: null | ProjectionType<DocType>,
                options?: null | QueryOptions<DocType>,
            ) {
                const id = ctx.req.param('id');
                if (!id) throwApiError(apiErrors.common.notFound);
                const document = await this.findOne(
                    {
                        ...filter || {},
                        _id: id,
                    },
                    projection,
                    options,
                );

                if (!document) throwApiError(apiErrors.common.notFound);
                return document;
            },
        );

        schema.static(
            'updateByRouteIdOrThrowNotFoundError',
            async function (
                ctx: Context,
                update: UpdateQuery<DocType>,
                filter?: QueryFilter<DocType>,
                options?: MongooseUpdateQueryOptions<DocType> | null,
            ) {
                const id = ctx.req.param('id');
                if (!id) throwApiError(apiErrors.common.notFound);
                const result = await this.updateOne(
                    {
                        ...filter || {},
                        _id: id,
                    },
                    update,
                    options,
                );

                if (!result.matchedCount) throwApiError(apiErrors.common.notFound);
                return result;
            },
        );
    },
);
