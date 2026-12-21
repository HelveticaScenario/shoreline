import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';

/**
 * The records of a patch history file, one JSON object per line. Records are
 * never edited or removed; ids are random or content hashes, so the lines of
 * two machines' copies of one file union into one history.
 */

const updateSchema = z.object({
    t: z.literal('u'),
    id: z.string().min(1),
    /** Parent updates; empty for the root. */
    p: z.array(z.string()),
    ts: z.number(),
    /** The source the engine played. */
    src: z.string(),
    /** What changed from the first parent, for display. */
    facets: z.array(z.string()),
    bpm: z.number().optional(),
    /** Bars completed on the transport, so the first bar is 0. */
    bar: z.number().optional(),
    /** The session peer whose run this is. */
    by: z.string().optional(),
    /** A live control edit made this change. */
    control: z.literal(true).optional(),
});

const saveSchema = z.object({
    t: z.literal('s'),
    id: z.string().min(1),
    /** The save this one follows on the save spine; null for the first. */
    prev: z.string().nullable(),
    ts: z.number(),
    /** The buffer text exactly as saved, broken or unapplied. */
    src: z.string(),
    /** The update playing when the saved text is what it plays. */
    u: z.string().optional(),
    by: z.string().optional(),
    /** Unsaved buffer text kept before a restore replaced it. */
    stash: z.literal(true).optional(),
});

const tagSchema = z.object({
    t: z.literal('tag'),
    id: z.string().min(1),
    ts: z.number(),
    op: z.enum(['set', 'del']),
    kind: z.enum(['label', 'star', 'scene']),
    name: z.string(),
    /** The tagged node; a scene's `del` names none. */
    node: z.string().optional(),
});

const pathSchema = z.object({
    t: z.literal('path'),
    id: z.string().min(1),
    ts: z.number(),
    /** Workspace-relative, `/`-separated. */
    path: z.string().min(1),
});

/** Every tag names its node, except a scene's `del`, which clears the name. */
const tagNamesNode = (tag: z.infer<typeof tagSchema>): boolean =>
    tag.kind === 'scene' && tag.op === 'del'
        ? tag.node === undefined
        : tag.node !== undefined;

const recordSchema = z
    .discriminatedUnion('t', [updateSchema, saveSchema, tagSchema, pathSchema])
    .refine((record) => record.t !== 'tag' || tagNamesNode(record));

export type UpdateRecord = z.infer<typeof updateSchema>;
export type SaveRecord = z.infer<typeof saveSchema>;
export type TagRecord = z.infer<typeof tagSchema>;
export type PathRecord = z.infer<typeof pathSchema>;
export type HistoryRecord = z.infer<typeof recordSchema>;

/**
 * The records of a history file's text. A line that does not parse or
 * validate, a torn last line or a record type this version does not know, is
 * skipped.
 */
export function parseLines(text: string): HistoryRecord[] {
    const records: HistoryRecord[] = [];
    for (const line of text.split('\n')) {
        const trimmed = line.trim();
        if (trimmed === '') {
            continue;
        }
        let value: unknown;
        try {
            value = JSON.parse(trimmed);
        } catch {
            continue;
        }
        const parsed = recordSchema.safeParse(value);
        if (parsed.success) {
            records.push(parsed.data);
        }
    }
    return records;
}

/** `record` as one line of a history file, newline included. */
export function serialize(record: HistoryRecord): string {
    return `${JSON.stringify(record)}\n`;
}

const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';

/** A random id: 16 base32 characters, 80 bits. */
export function newId(): string {
    const bytes = randomBytes(10);
    let bits = 0;
    let value = 0;
    let id = '';
    for (const byte of bytes) {
        value = (value << 8) | byte;
        bits += 8;
        while (bits >= 5) {
            bits -= 5;
            id += BASE32[(value >>> bits) & 31];
        }
    }
    return id;
}

/**
 * The id of the root of the history of the file at workspace-relative
 * `relPath` holding `text`, which names its history file. Machines that open
 * the same file offline agree on it; equal text at two paths does not.
 */
export function rootIdOf(relPath: string, text: string): string {
    return createHash('sha256')
        .update(`${relPath}\0${text}`)
        .digest('hex')
        .slice(0, 16);
}
