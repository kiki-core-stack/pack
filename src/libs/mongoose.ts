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
    objectKeys,
} from 'ts-extras';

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
 * The model hooks accept these fields on `save` (including `create`) and on ordinary `updateOne`/`findOneAndUpdate`
 * operations. Update documents and operator operands must be plain objects. The hooks reject `insertMany`, `updateMany`,
 * replacements, pipeline updates and upserts even when the fields are absent. Within `bulkWrite`, ordinary updates
 * to other fields and deletes are allowed.
 * Field values must be strings; undefined is treated as unset.
 *
 * `verify<Field>` throws when the field was not selected by the query. On a successful match with outdated hash
 * parameters, it rehashes with the new parameters and writes it back if `_id` was selected (failures are only logged).
 */
export function registerMongooseSchemaArgon2HashFieldHandlers<DocType, M>(schema: Schema<DocType, M>, fields: string[]) {
    const fieldList = fields.join(', ');

    function lock(operation: string): never {
        throw new Error(`${operation} is not supported on models with Argon2 hash fields: ${fieldList}`);
    }

    function checkUpdatePath(path: string, operator: string) {
        const dot = path.indexOf('.');
        if (!fields.includes(dot === -1 ? path : path.slice(0, dot))) return false;
        if (dot === -1 && allowedUpdateOperators.has(operator)) return true;
        throw new Error(`Update operator ${operator} cannot write Argon2 hash fields: ${fieldList}`);
    }

    /**
     * Rejects update operators other than the allowed ones that touch the fields. Returns whether the update writes the
     * fields through an allowed operator.
     */
    function checkUpdate(update: unknown) {
        if (!isPlainObject(update)) lock('Non-plain update');
        let writesField = false;
        for (const [key, value] of objectEntries(update)) {
            if (!key.startsWith('$')) {
                writesField = checkUpdatePath(key, '$set') || writesField;
                continue;
            }

            if (!isPlainObject(value)) lock(`Non-plain ${key} operand`);
            for (const path of objectKeys(value)) {
                writesField = checkUpdatePath(path, key) || writesField;
                if (key === '$rename') {
                    const target: unknown = value[path];
                    if (typeof target !== 'string') lock('Non-string $rename target');
                    checkUpdatePath(target, key);
                }
            }
        }

        return writesField;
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
        [
            'findOneAndUpdate',
            'updateOne',
        ],
        async function (this: Query<unknown, unknown>) {
            if (this.getOptions().upsert) lock('Upsert');
            const update = this.getUpdate();
            if (Array.isArray(update)) lock('Aggregation pipeline update');
            if (!update || !checkUpdate(update)) return;
            await hashFields(update);
            await hashFields(update.$set);
            await hashFields(update.$setOnInsert);
        },
    );

    schema.pre('insertMany', () => lock('insertMany'));
    schema.pre('updateMany', () => lock('updateMany'));
    schema.pre(
        [
            'findOneAndReplace',
            'replaceOne',
        ],
        () => lock('Replace'),
    );

    schema.pre(
        'bulkWrite',
        (operations: AnyBulkWriteOperation[]) => {
            for (const operation of operations) {
                if ('insertOne' in operation || 'replaceOne' in operation) lock('bulkWrite insertOne or replaceOne');
                const write = 'updateOne' in operation ? operation.updateOne : 'updateMany' in operation ? operation.updateMany : undefined;
                if (!write) continue;
                if (write.upsert) lock('bulkWrite upsert');
                if (Array.isArray(write.update)) lock('bulkWrite aggregation pipeline update');
                if (checkUpdate(write.update)) throw new Error(`bulkWrite cannot write Argon2 hash fields: ${fieldList}`);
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
