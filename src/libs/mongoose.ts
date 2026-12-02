import {
    isPlainObject,
    upperFirst,
} from 'es-toolkit';
import type {
    AnyBulkWriteOperation,
    Document,
    Model,
    Query,
    Schema,
} from 'mongoose';
import {
    objectEntries,
    objectHasOwn,
    objectValues,
} from 'ts-extras';
import type { UnknownRecord } from 'type-fest';

import { logger } from './_internals/logger';
import {
    hashPasswordWithArgon2,
    isArgon2PasswordHashOutdated,
    verifyPasswordWithArgon2,
} from './password-argon2';

/**
 * Update operators allowed on hashed fields; `$set` and `$setOnInsert` values are hashed, `$unset` only removes the
 * field.
 */
const allowedUpdateOperators = new Set([
    '$set',
    '$setOnInsert',
    '$unset',
]);

/**
 * Hashes the given top-level fields with argon2id on write and generates a `verify<Field>` document method for each
 * field.
 *
 * Handles save, insertMany, update-style (top-level fields, `$set`, `$setOnInsert`) and replace-style operations;
 * writes that cannot be hashed safely (aggregation pipeline updates, bulkWrite, other update operators) throw when they
 * touch these fields, to avoid writing plaintext.
 * Field values must be strings; undefined is treated as unset.
 *
 * `verify<Field>` throws when the field was not selected by the query. On a successful match with outdated hash
 * parameters, it rehashes with the new parameters and writes it back if `_id` was selected (failures are only logged).
 */
export function registerMongooseSchemaArgon2HashFieldHandlers<DocType, M>(schema: Schema<DocType, M>, fields: string[]) {
    function hasAnyField(value: unknown) {
        return isPlainObject(value) && fields.some((field) => objectHasOwn(value, field));
    }

    async function hashFields(target: unknown) {
        if (!isPlainObject(target)) return;
        for (const field of fields) {
            if (target[field] !== undefined) target[field] = await hashFieldValue(field, target[field]);
        }
    }

    async function hashFieldValue(field: string, value: unknown) {
        if (typeof value !== 'string') throw new TypeError(`Argon2 hash field ${field} must be a string`);
        return await hashPasswordWithArgon2(value);
    }

    schema.pre(
        'save',
        async function () {
            for (const field of fields) {
                const value: unknown = this.get(field);
                if (this.isModified(field) && value !== undefined) this.set(field, await hashFieldValue(field, value));
            }
        },
    );

    schema.pre(
        'insertMany',
        async (docs: unknown[]) => {
            for (const doc of docs) await hashFields(doc);
        },
    );

    schema.pre(
        [
            'findOneAndUpdate',
            'updateMany',
            'updateOne',
        ],
        async function (this: Query<unknown, unknown>) {
            const update = this.getUpdate();
            if (!update) return;
            if (Array.isArray(update)) {
                for (const stage of update) {
                    for (const [operator, spec] of objectEntries(stage)) {
                        if (operator === '$replaceRoot' || operator === '$replaceWith' || hasAnyField(spec)) {
                            throw new Error(`Aggregation pipeline updates cannot write Argon2 hash fields: ${fields.join(', ')}`);
                        }
                    }
                }

                return;
            }

            for (const [key, value] of objectEntries(update)) {
                if (!key.startsWith('$') || allowedUpdateOperators.has(key)) continue;
                // The target field of `$rename` is in the value, not the key.
                const writesField = key === '$rename'
                    ? isPlainObject(value) && objectValues(value).some((target) => typeof target === 'string' && fields.includes(target))
                    : hasAnyField(value);

                if (writesField) throw new Error(`Update operator ${key} cannot write Argon2 hash fields: ${fields.join(', ')}`);
            }

            await hashFields(update);
            await hashFields(update.$set);
            await hashFields(update.$setOnInsert);
        },
    );

    schema.pre(
        [
            'findOneAndReplace',
            'replaceOne',
        ],
        async function (this: Query<unknown, unknown>) {
            await hashFields(this.getUpdate());
        },
    );

    schema.pre(
        'bulkWrite',
        (operations: AnyBulkWriteOperation[]) => {
            for (const operation of operations) {
                const [operationData] = objectValues(operation) as UnknownRecord[];
                const writes = [
                    operationData?.document,
                    operationData?.replacement,
                    ...[operationData?.update].flat(),
                ];

                const touchesField = writes.some(
                    (write) => hasAnyField(write) || (isPlainObject(write) && objectValues(write).some(hasAnyField)),
                );

                if (touchesField) throw new Error(`bulkWrite cannot write Argon2 hash fields: ${fields.join(', ')}`);
            }
        },
    );

    for (const field of fields) {
        schema.method(
            `verify${upperFirst(field)}`,
            async function (this: Document, input: string) {
                const hashed: unknown = this.get(field);
                if (typeof hashed !== 'string') throw new TypeError(`Argon2 hash field ${field} is not selected`);
                if (!await verifyPasswordWithArgon2(hashed, input)) return false;
                // Without a selected `_id`, `ignoreUndefined` would drop it from the filter and the update could hit
                // another document with the same hash, so the rehash is skipped.
                const id: unknown = this._id;
                if (id !== undefined && isArgon2PasswordHashOutdated(hashed)) {
                    // Only while the stored hash is still the verified one: a rehash finishing after a concurrent
                    // change of the field must not write the old value back.
                    await (this.constructor as Model<unknown>).updateOne(
                        {
                            _id: id,
                            [field]: hashed,
                        },
                        { $set: { [field]: input } },
                    ).catch((error: unknown) => {
                        logger.error(
                            'Failed to rehash outdated Argon2 hash field',
                            {
                                error,
                                field,
                            },
                        );
                    });
                }

                return true;
            },
        );
    }
}
