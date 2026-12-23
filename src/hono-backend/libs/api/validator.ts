import {
    resolver,
    validator,
} from 'hono-openapi';

import { selectLocaleCatalogs } from '../../../i18n/catalogs';
import { defaultLocale } from '../../../i18n/locales';
import type { ValidationFailedErrorData } from '../../../types/api';
import type {
    Locale,
    LocaleCatalogs,
    LocalizedMessage,
} from '../../../types/i18n';
import * as apiErrors from '../../api-errors';
import { getRequestLocale } from '../../middlewares/locale-detector';

import { toApiValidationError } from './_internals/validation';
import { errors } from './docs';
import { ApiError } from './error';

/**
 * `validationFailed` for one field whose message is translated when the response is built, so it can be thrown
 * without the request context.
 */
class FieldValidationApiError extends ApiError<typeof apiErrors.common.validationFailed> {
    readonly #localizedMessage: LocalizedMessage;
    readonly #path: Array<number | string>;

    constructor(path: Array<number | string>, localizedMessage: LocalizedMessage) {
        super(
            apiErrors.common.validationFailed,
            { errorData: createFieldValidationErrorData(path, localizedMessage[defaultLocale]) },
        );

        this.#localizedMessage = localizedMessage;
        this.#path = path;
    }

    override toResponseData(locale: Locale, requestId?: string) {
        return {
            ...super.toResponseData(locale, requestId),
            errorData: createFieldValidationErrorData(this.#path, this.#localizedMessage[locale]),
        };
    }
}

// Constants
const validationErrorResponse = {
    content: { 'application/json': { schema: resolver(errors(apiErrors.common.validationFailed)[400]!) } },
    description: 'Validation failed',
};

// Functions
/**
 * `routeValidator` (hono-openapi `validator`) that throws `validationFailed` with the issues translated into the
 * request's locale, so validation errors share the API error format and go through the app error handler.
 *
 * Documents that `400` unless a custom `hook` is passed. A `400` in the route's own docs replaces it, so list
 * `validationFailed` there too.
 */
export const apiValidator: typeof validator = (target, schema, hook, options) => validator(
    target,
    schema,
    hook ?? ((result, ctx) => {
        if (!result.success) throw toApiValidationError(result.error, getRequestLocale(ctx));
    }),
    hook
        ? options
        : {
            validationErrorResponse,
            ...options,
        },
);

function createFieldValidationErrorData(path: Array<number | string>, message: string): ValidationFailedErrorData {
    return {
        issues: [
            {
                code: 'custom',
                message,
                path,
            },
        ],
    };
}

/**
 * Throws `validationFailed` for one field, like a schema issue at `path`, for checks that need data beyond the input
 * (e.g. the stored password).
 */
export function throwFieldValidationError<T>(
    path: Array<number | string>,
    catalogs: LocaleCatalogs<T>,
    select: (messages: T) => string,
): never {
    throw new FieldValidationApiError(path, selectLocaleCatalogs(catalogs, select));
}
