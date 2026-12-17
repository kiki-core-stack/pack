import type { ClientSession } from 'mongoose';

import { JobType } from '../constants/job';
import { JobOutboxEventModel } from '../models/job/outbox-event';
import { jobOutboxEventPayloadVariants } from '../schemas/job';
import type { CreateJobOutboxEventInput } from '../types/job';

import * as z from './zod';

const createJobOutboxEventInputSchema = z.object({
    nextPublishAt: z.date().optional(),
    payload: z.unknown(),
    type: z.enum(JobType),
});

/**
 * Does not start a transaction: pass the business transaction's session to persist its changes and events atomically.
 */
export async function createJobOutboxEvents(events: CreateJobOutboxEventInput[], session?: ClientSession) {
    return await JobOutboxEventModel.insertMany(
        await Promise.all(events.map(async (event) => {
            const input = await createJobOutboxEventInputSchema.parseAsync(event);
            return {
                ...input,
                payload: await jobOutboxEventPayloadVariants.parse(input.type, input.payload),
            };
        })),
        session ? { session } : {},
    );
}
