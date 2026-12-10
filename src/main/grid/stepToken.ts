/**
 * One step of a steps string, as the grid reads and writes it. The grid
 * writes a step's parts in one order: the note with its velocity, then the
 * ratchet, then the chance (`c3'3.5*2?0.5`), and each note of a stack
 * carries the velocity (`[c3'4,e3'4]`).
 */

/** The velocity a step plays at when it gives none. */
export const FULL_VELOCITY = 5;

export interface PlayedStep {
    notes: string[];
    velocity: number;
    /** `*2`, `*3` or `*4`, or empty. */
    ratchet: string;
    /** `?` or `?0.5`, or empty. */
    chance: string;
}

export type Step =
    | { kind: 'rest' }
    | { kind: 'tie' }
    | ({ kind: 'played' } & PlayedStep)
    /** A step the grid doesn't take apart, such as `<c3 e3>`. */
    | { kind: 'other' };

const NOTE = /^([^'*?[\]<>,\s]+)(?:'(\d+(?:\.\d+)?))?$/;
const SUFFIXES = /^(\*[234])?(\?(?:\d*\.?\d+)?)?$/;

export function readStep(text: string): Step {
    if (text === '-' || text === '~') {
        return { kind: 'rest' };
    }
    if (text === '_') {
        return { kind: 'tie' };
    }
    const stack = /^\[([^\]]*)\](.*)$/.exec(text);
    const [notesText, suffixText] = stack
        ? [stack[1], stack[2]]
        : splitSuffixes(text);
    const suffixes = SUFFIXES.exec(suffixText);
    const notes = notesText.split(',').map((note) => NOTE.exec(note.trim()));
    if (!suffixes || notes.some((note) => !note)) {
        return { kind: 'other' };
    }
    const velocity = notes.find((note) => note![2] !== undefined)?.[2];
    return {
        chance: suffixes[2] ?? '',
        kind: 'played',
        notes: notes.map((note) => note![1]),
        ratchet: suffixes[1] ?? '',
        velocity: velocity === undefined ? FULL_VELOCITY : Number(velocity),
    };
}

/** `c3'4*2?` as `["c3'4", "*2?"]`. */
function splitSuffixes(text: string): [string, string] {
    const at = text.search(/[*?]/);
    return at < 0 ? [text, ''] : [text.slice(0, at), text.slice(at)];
}

export function writeStep({
    chance,
    notes,
    ratchet,
    velocity,
}: PlayedStep): string {
    const mark = velocity === FULL_VELOCITY ? '' : `'${round(velocity)}`;
    const played = notes.map((note) => note + mark);
    const body = played.length === 1 ? played[0] : `[${played.join(',')}]`;
    return body + ratchet + chance;
}

function round(value: number): string {
    return String(Math.round(value * 100) / 100);
}

/** Whether `text` is a step that plays. */
export function isPlayed(text: string): boolean {
    const step = readStep(text);
    return step.kind === 'played' || step.kind === 'other';
}
