import { z } from 'zod';

/** When a queued update applies, as every IPC and session message carries it. */
export const queuedTriggerSchema = z.enum(['Immediate', 'NextBeat', 'NextBar']);
