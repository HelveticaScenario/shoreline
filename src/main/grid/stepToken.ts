/**
 * One step of a steps string, as the grid reads and writes it. A step is read
 * with the mini-notation parser, so any step `$grid` plays reads here. The
 * grid writes a played step as its note with its velocity, then its marks
 * (`c3'3.5*2?0.5`), and gives each note of a stack the velocity
 * (`[c3'4,e3'4]`).
 */
import type { MiniAST } from '../dsl/miniNotation/ast';
import { parseMini } from '../dsl/miniNotation/parser';

/** The velocity a step plays at when it gives none. */
export const FULL_VELOCITY = 5;

export interface PlayedStep {
    notes: string[];
    velocity: number;
    /** The ratchet and chance, as written (`*2?0.5`), or empty. */
    marks: string;
}

export type Step =
    | { kind: 'rest' }
    | { kind: 'tie' }
    | ({ kind: 'played' } & PlayedStep)
    /** A step the grid doesn't take apart, such as `<c3 e3>`. */
    | { kind: 'other' };

const OTHER: Step = { kind: 'other' };

/** A velocity mark straight after a note or stack. */
const VELOCITY_MARK = /^'-?(?:\d+(?:\.\d+)?|\.\d+)/;

export function readStep(text: string): Step {
    if (text === '-' || text === '~') {
        return { kind: 'rest' };
    }
    if (text === '_') {
        return { kind: 'tie' };
    }
    let ast: MiniAST;
    try {
        ast = parseMini(text);
    } catch {
        return OTHER;
    }
    let velocity: number | undefined;
    while ('Fast' in ast || 'Degrade' in ast || 'Velocity' in ast) {
        if ('Velocity' in ast) {
            velocity = ast.Velocity[1];
            ast = ast.Velocity[0];
        } else {
            ast = 'Fast' in ast ? ast.Fast[0] : ast.Degrade[0];
        }
    }
    const stack =
        'FastCat' in ast &&
        ast.FastCat.length === 1 &&
        'Stack' in ast.FastCat[0][0]
            ? ast.FastCat[0][0].Stack
            : null;
    const notes: string[] = [];
    let end = 0;
    for (let note of stack ?? [ast]) {
        if ('Velocity' in note) {
            velocity ??= note.Velocity[1];
            note = note.Velocity[0];
        }
        if (!('Pure' in note)) {
            return OTHER;
        }
        const { span } = note.Pure;
        notes.push(text.slice(span.start, span.end));
        end = span.end;
    }
    if (stack) {
        end = text.indexOf(']', end) + 1;
    }
    end += VELOCITY_MARK.exec(text.slice(end))?.[0].length ?? 0;
    return {
        kind: 'played',
        marks: text.slice(end),
        notes,
        velocity: velocity ?? FULL_VELOCITY,
    };
}

export function writeStep({ marks, notes, velocity }: PlayedStep): string {
    const mark = velocity === FULL_VELOCITY ? '' : `'${round(velocity)}`;
    const played = notes.map((note) => note + mark);
    const body = played.length === 1 ? played[0] : `[${played.join(',')}]`;
    return body + marks;
}

function round(value: number): string {
    return String(Math.round(value * 100) / 100);
}

/** Whether `text` is a step that plays. */
export function isPlayed(text: string): boolean {
    return text !== '-' && text !== '~' && text !== '_';
}
