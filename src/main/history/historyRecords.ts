import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
    HISTORY_TIME_MAX,
    historyTimeSchema,
} from '../../shared/historySchemas';

/**
 * The records of a patch history file, one JSON object per line. Records are
 * never edited or removed and their ids are random, so the lines of two
 * machines' copies of one file union into one history.
 */

/** Whether `rel` stays inside the folder it is relative to. */
const isInside = (rel: string): boolean => !rel.split(/[\\/]/).includes('..');

const updateSchema = z.object({
    t: z.literal('u'),
    id: z.string().min(1),
    /** The update this one follows; null for the first. */
    prev: z.string().nullable(),
    ts: historyTimeSchema,
    /** The source the engine played. */
    src: z.string(),
    /** What changed from `prev`, for display. */
    facets: z.array(z.string()),
    bpm: z.number().optional(),
    /** Bars completed on the transport, so the first bar is 0. */
    bar: z.number().optional(),
    /** A live control edit made this change. */
    control: z.literal(true).optional(),
    /** The name of the session player who made this change. */
    by: z.string().optional(),
});

const tagSchema = z.object({
    t: z.literal('tag'),
    id: z.string().min(1),
    ts: historyTimeSchema,
    op: z.enum(['set', 'del']),
    kind: z.enum(['label', 'star']),
    name: z.string(),
    /** The tagged node. */
    node: z.string(),
    /** The name of the session player who tagged it. */
    by: z.string().optional(),
});

const pathSchema = z.object({
    t: z.literal('path'),
    id: z.string().min(1),
    ts: historyTimeSchema,
    /** Workspace-relative, `/`-separated. */
    path: z.string().min(1).refine(isInside),
    /** The id in the file's header when it is a copy of that history's patch. */
    copyOf: z.string().optional(),
});

const recordSchema = z.discriminatedUnion('t', [
    updateSchema,
    tagSchema,
    pathSchema,
]);

export type UpdateRecord = z.infer<typeof updateSchema>;
export type TagRecord = z.infer<typeof tagSchema>;
export type PathRecord = z.infer<typeof pathSchema>;
export type HistoryRecord = UpdateRecord | TagRecord | PathRecord;

/** What the line of a path record holds, and that of no other record. */
export const PATH_RECORD_MARK = '"t":"path"';

/**
 * The records of a history file's text, those whose line holds `holding`. A
 * line that does not parse or validate, a torn last line or a record type
 * this version does not know, is skipped. A record is kept as its line has
 * it, the fields a newer version added included, so one written back is the
 * same line, which Git's union merge keeps once.
 */
export function parseLines(text: string, holding = ''): HistoryRecord[] {
    const records: HistoryRecord[] = [];
    for (const line of text.split('\n')) {
        const trimmed = line.trim();
        if (trimmed === '' || !trimmed.includes(holding)) {
            continue;
        }
        let value: unknown;
        try {
            value = JSON.parse(trimmed);
        } catch {
            continue;
        }
        if (recordSchema.safeParse(value).success) {
            records.push(value as HistoryRecord);
        }
    }
    return records;
}

/** `record` as one line of a history file, newline included. */
export function serialize(record: HistoryRecord): string {
    return `${JSON.stringify(record)}\n`;
}

/** A random id for a record. */
export const newId = (): string => randomUUID();

/**
 * `now`, or just past the newest of `earlier` when a clock ran backwards:
 * a record is always stamped after those it follows or links, so `(ts, id)`
 * lists every history in order. No stamp is past the last one readable.
 */
export const stampAfter = (
    now: number,
    ...earlier: ({ ts: number } | null)[]
): number =>
    Math.min(
        HISTORY_TIME_MAX,
        Math.max(now, ...earlier.map((node) => (node ? node.ts + 1 : now))),
    );

/**
 * The id of a new history for the file at workspace-relative `relPath` holding
 * `text` and no id of its own. Machines that start on the same file offline
 * agree on it; equal text at two paths does not.
 */
export function historyIdOf(relPath: string, text: string): string {
    return createHash('sha256')
        .update(`${relPath}\0${text}`)
        .digest('hex')
        .slice(0, 16);
}
