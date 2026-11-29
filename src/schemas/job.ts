import { JobType } from '../constants/job';
import * as z from '../libs/zod';

export const jobOutboxEventPayloadVariants = z.discriminatedMap(
    'type',
    'payload',
    {
        [JobType.SendEmail]: z.object({ recordId: z.objectIdString() }),
        [JobType.SendSms]: z.object({ recordId: z.objectIdString() }),
    } satisfies Readonly<Record<JobType, z.ZodType>>,
);
