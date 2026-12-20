import { readSongScript, type SongScript } from '@shoreline/lang';
import { z } from 'zod';

/** The most cue lines a song's state names. */
export const SONG_LINES_MAX = 10_000;

/**
 * The most pairs of lines `alignLines` compares between the ends two
 * scripts share; past it, only those ends line up.
 */
const ALIGN_MAX_CELLS = 1_000_000;

/** A `cue(`/`queue(` line of a song script, 1-based, and a hash of its text. */
export const songLineSchema = z.object({
    line: z.number().int().positive(),
    hash: z.string().max(16),
});

export type SongLine = z.infer<typeof songLineSchema>;

export const songLinesSchema = z.array(songLineSchema).max(SONG_LINES_MAX);

/** The 32-bit FNV-1a hash of `text`, in base 36. */
function hashOf(text: string): string {
    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
        hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
    }
    return (hash >>> 0).toString(36);
}

/**
 * The lines of song script `text`, read as `script`, that hold a `cue(` or
 * `queue(`, in order, each once.
 */
export function songLines(
    text: string,
    script: SongScript = readSongScript(text),
): SongLine[] {
    const lines = text.split('\n');
    const numbers = [...new Set(script.refs.map(({ line }) => line))].sort(
        (a, b) => a - b,
    );
    return numbers.slice(0, SONG_LINES_MAX).map((line) => ({
        hash: hashOf((lines[line - 1] ?? '').trim()),
        line,
    }));
}

/**
 * Where each line of `from` is in `to`, two versions of one script's cue
 * lines: the longest run of lines with the same text, in order, that both
 * share. A line edited or deleted in `to` has no entry.
 */
export function alignLines(
    from: readonly SongLine[],
    to: readonly SongLine[],
): Map<number, number> {
    const aligned = new Map<number, number>();
    const same = (i: number, j: number) => from[i].hash === to[j].hash;
    let head = 0;
    while (head < from.length && head < to.length && same(head, head)) {
        aligned.set(from[head].line, to[head].line);
        head++;
    }
    let fromEnd = from.length;
    let toEnd = to.length;
    while (fromEnd > head && toEnd > head && same(fromEnd - 1, toEnd - 1)) {
        fromEnd--;
        toEnd--;
        aligned.set(from[fromEnd].line, to[toEnd].line);
    }
    const rows = fromEnd - head;
    const cols = toEnd - head;
    if (rows === 0 || cols === 0 || rows * cols > ALIGN_MAX_CELLS) {
        return aligned;
    }
    // The length of the longest common run from each pair of lines onward.
    const after = new Uint32Array((rows + 1) * (cols + 1));
    const at = (i: number, j: number) => i * (cols + 1) + j;
    for (let i = rows - 1; i >= 0; i--) {
        for (let j = cols - 1; j >= 0; j--) {
            after[at(i, j)] = same(head + i, head + j)
                ? after[at(i + 1, j + 1)] + 1
                : Math.max(after[at(i + 1, j)], after[at(i, j + 1)]);
        }
    }
    let i = 0;
    let j = 0;
    while (i < rows && j < cols) {
        if (same(head + i, head + j)) {
            aligned.set(from[head + i].line, to[head + j].line);
            i++;
            j++;
        } else if (after[at(i + 1, j)] >= after[at(i, j + 1)]) {
            i++;
        } else {
            j++;
        }
    }
    return aligned;
}
