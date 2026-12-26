import { z } from 'zod';
import { HISTORY_NAME_MAX, HISTORY_NODE_ID_MAX } from './historyTypes';

/** The latest time a `Date` can hold. */
export const HISTORY_TIME_MAX = 8.64e15;

/** When a node or record was made; dates show no other number. */
export const historyTimeSchema = z.number().min(0).max(HISTORY_TIME_MAX);

/** A history node's id as the panel and session peers send it. */
export const historyNodeIdSchema = z.string().min(1).max(HISTORY_NODE_ID_MAX);

const tagNameSchema = z.string().trim().min(1).max(HISTORY_NAME_MAX);

export const historyRowSchema = z.object({
    id: z.string(),
    /** The update this one follows; null for the first. */
    prev: z.string().nullable(),
    ts: historyTimeSchema,
    bpm: z.number().optional(),
    bar: z.number().optional(),
    /** What changed from `prev`. */
    facets: z.array(z.string()),
    labels: z.array(z.string()),
    starred: z.boolean(),
    /** A live control edit made it. */
    control: z.literal(true).optional(),
    /** The name of the session player who made it. */
    by: z.string().optional(),
});

export const historyViewSchema = z.object({
    /** The history's updates, in no order; the panel orders them. */
    rows: z.array(historyRowSchema),
    /** The update the engine plays now, when it plays this patch. */
    sounding: z.string().nullable(),
});

export const starResultSchema = z.object({
    /**
     * `waiting` when the run held for its bar gets the star once it plays,
     * `none` when the patch has never played.
     */
    star: z.enum(['set', 'waiting', 'none']),
    /** The buffer holds code the starred update does not play. */
    unplayed: z.boolean(),
});

/** A change to a node's labels or star. */
export const tagEditSchema = z.union([
    z.object({
        kind: z.literal('label'),
        name: tagNameSchema,
        node: historyNodeIdSchema,
        op: z.enum(['set', 'del']),
    }),
    z.object({
        kind: z.literal('label'),
        name: tagNameSchema,
        node: historyNodeIdSchema,
        op: z.literal('rename'),
        to: tagNameSchema,
    }),
    z.object({
        kind: z.literal('star'),
        node: historyNodeIdSchema,
        op: z.enum(['set', 'del']),
    }),
]);
