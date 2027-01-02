import { buildMongooseModel } from '@kikiutils/mongoose/builders';
import * as s from '@kikiutils/mongoose/schema-builders';
import type {
    BaseMongooseHydratedDocument,
    BaseMongoosePaginateModel,
} from '@kikiutils/mongoose/types';
import { isPlainObject } from 'es-toolkit';
import {
    Schema,
    Types,
} from 'mongoose';
import type {
    ProjectionFields,
    Query,
} from 'mongoose';
import {
    objectEntries,
    objectKeys,
} from 'ts-extras';

import * as lruStore from '../stores/lru';
import type { SmartDataToBaseMongooseDocType } from '../types/data';
import type { FileData } from '../types/data/file';

/**
 * Public files only (deduplicated by hash, served from the public bucket); a private file keeps its key and metadata in
 * the document that owns it.
 */
export type File = SmartDataToBaseMongooseDocType<FileData>;
export type FileDocument = BaseMongooseHydratedDocument<File>;
type FileModel = BaseMongoosePaginateModel<File>;
type FileQuery = Query<FileDocument | FileDocument[] | null, File>;

const schema = new Schema<File, FileModel>(
    {
        extension: s.string().trim().optional(),
        hash: s.string().trim().unique().required(),
        image: {
            _id: false,
            required: false,
            type: {
                height: s.int32().min(1).required(),
                width: s.int32().min(1).required(),
            },
        },
        mimeType: s.string().trim().required(),
        size: s.number().min(0).required(),
    },
    {
        timestamps: {
            createdAt: true,
            updatedAt: false,
        },
    },
);

const cacheHitQueries = new WeakSet<FileQuery>();

/**
 * Only queries that look up purely by `_id` (`findOne`) or `_id.$in` (`find`) are cached; queries whose projection
 * excludes `_id` and lean ones are not. Mongoose's own `Model.exists()` is a lean `findOne`.
 */
function getCacheableFileIds(query: FileQuery, op: 'find' | 'findOne') {
    if (query.mongooseOptions().lean) return;
    const projection = query.projection();
    if (projection?._id === 0 || projection?._id === false) return;
    const filter = query.getFilter();
    if (objectKeys(filter).length !== 1) return;
    let ids: unknown[];
    if (op === 'findOne') ids = [filter._id];
    else if (isPlainObject(filter._id) && objectKeys(filter._id).length === 1 && Array.isArray(filter._id.$in)) {
        ids = filter._id.$in;
    } else return;

    if (!ids.length || !ids.every((id) => typeof id === 'string' || id instanceof Types.ObjectId)) return;
    return [...new Set(ids.map(String))];
}

function serializeProjection(projection: null | ProjectionFields<File> | undefined) {
    if (!projection) return '';
    return objectEntries(projection).map(([key, value]) => `${key}:${value}`).sort().join(',');
}

/**
 * File documents are immutable, so they are cached in a local LRU with no invalidation mechanism.
 * Mongoose has no public API for a query pre hook to return a result (`skipMiddlewareFunction` does not apply to query
 * hooks), so on a hit the untyped internal `_find`/`_findOne` are overridden to skip the query; recheck when
 * upgrading Mongoose.
 */
for (const op of [
    'find',
    'findOne',
] as const) {
    schema.pre<FileQuery>(
        op,
        function () {
            const ids = getCacheableFileIds(this, op);
            if (!ids) return;
            const projection = this.projection();
            const projectionKey = serializeProjection(projection);
            const allFileData = ids.map((id) => lruStore.file.document.getItem(id, projectionKey));
            if (allFileData.some((fileData) => !fileData)) return;
            // Mongo returns _id unless excluded (such queries are not cached); hydrate drops fields outside an inclusive projection, so keep _id explicitly for populate to match the documents.
            const hydrateProjection = projection && {
                ...projection,
                _id: 1,
            };

            const files = allFileData.map((fileData) => FileModel.hydrate(fileData, hydrateProjection));
            cacheHitQueries.add(this);
            Object.assign(this, { [`_${op}`]: async () => op === 'find' ? files : files[0] });
        },
    );

    schema.post<FileQuery>(
        op,
        function (result: FileDocument | FileDocument[] | null) {
            if (!result || cacheHitQueries.has(this) || !getCacheableFileIds(this, op)) return;
            const projectionKey = serializeProjection(this.projection());
            for (const file of Array.isArray(result) ? result : [result]) {
                lruStore.file.document.setItem(file.toObject(), file._id.toHexString(), projectionKey);
            }
        },
    );
}

export const FileModel = buildMongooseModel<File, FileModel>('file.files', 'File', schema);
