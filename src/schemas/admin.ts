import { AdminLogType } from '../constants/admin';
import * as z from '../libs/zod';

export const adminLogMetadataVariants = z.discriminatedMap(
    'type',
    'metadata',
    { [AdminLogType.Other]: z.undefined() } satisfies Readonly<Record<AdminLogType, z.ZodType>>,
);
