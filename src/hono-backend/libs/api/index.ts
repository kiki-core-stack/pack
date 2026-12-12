import { strictIsoDateString } from '../../../libs/zod/date';
import type { ApiSuccessResponseData } from '../../../types/api';

export function createApiSuccessResponseData<D extends object | undefined = undefined>(
    data?: D,
): ApiSuccessResponseData<D> {
    return {
        data,
        success: true,
    };
}

/**
 * Input field for updates checked against concurrent changes: the `updatedAt` the client read, passed to
 * `document.assertUpdateIfUnmodified` (`@kikiutils/mongoose`) so a stale update is rejected with `conflict`.
 */
export const notModifiedInputShape = { updatedAt: strictIsoDateString() };
