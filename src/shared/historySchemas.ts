import { z } from 'zod';
import { HISTORY_NAME_MAX, HISTORY_NODE_ID_MAX } from './historyTypes';

/** A history node's id as the panel and session peers send it. */
export const historyNodeIdSchema = z.string().min(1).max(HISTORY_NODE_ID_MAX);

const tagNameSchema = z.string().trim().min(1).max(HISTORY_NAME_MAX);

export const historyRowSchema = z.object({
    id: z.string(),
    /** An update is a change in what played; a save is the buffer as saved. */
    kind: z.enum(['update', 'save']),
    /** An update's parent updates, or the save a save follows. */
    parents: z.array(z.string()),
    ts: z.number(),
    bpm: z.number().optional(),
    bar: z.number().optional(),
    /** The session peer whose run, control edit or save this is. */
    by: z.string().optional(),
    /** What changed from the first parent; empty for saves. */
    facets: z.array(z.string()),
    labels: z.array(z.string()),
    starred: z.boolean(),
    /** The scene names pointing at this node. */
    scenes: z.array(z.string()),
    /** On a save: the update playing when the saved text was what played. */
    update: z.string().optional(),
    /** On an update: a live control edit made it. */
    control: z.literal(true).optional(),
    /** On a save: buffer text kept before a restore replaced it. */
    stash: z.literal(true).optional(),
});

export const historyViewSchema = z.object({
    /** The history's nodes, in no order; the panel orders them. */
    rows: z.array(historyRowSchema),
    /** The update the next run follows. */
    head: z.string().nullable(),
    /** The save the next save follows. */
    saveHead: z.string().nullable(),
    /** The update the engine plays now, when it plays this patch. */
    sounding: z.string().nullable(),
});

/** A change to a node's labels, star or scene names. */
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
    z.object({
        kind: z.literal('scene'),
        name: tagNameSchema,
        node: historyNodeIdSchema,
        op: z.literal('set'),
    }),
    z.object({
        kind: z.literal('scene'),
        name: tagNameSchema,
        op: z.literal('del'),
    }),
]);
