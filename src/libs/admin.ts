import type { ClientSession } from 'mongoose';

import { AdminLogModel } from '../models/admin/log';
import { adminLogMetadataVariants } from '../schemas/admin';
import type { CreateAdminLogInput } from '../types/admin';

export async function createAdminLog(input: CreateAdminLogInput, session?: ClientSession) {
    const metadata = await adminLogMetadataVariants.parse(input.type, input.metadata);
    const [adminLog] = await AdminLogModel.create(
        [
            {
                ...input,
                ...metadata === undefined ? {} : { metadata },
            },
        ],
        session ? { session } : {},
    );

    return adminLog!;
}
