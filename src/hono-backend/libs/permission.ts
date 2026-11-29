import type { Arrayable } from 'type-fest';

import { hasPermission } from '../../libs/permission';
import type { PrincipalPermissions } from '../../types/permission';
import * as apiErrors from '../api-errors';

import { throwApiError } from './api/error';

export function assertPermission(granted: PrincipalPermissions, required: Arrayable<string>) {
    if (!hasPermission(granted, required)) throwApiError(apiErrors.common.forbidden);
}
