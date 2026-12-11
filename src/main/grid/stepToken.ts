/**
 * One step of a steps string, as the grid reads and writes it. A step is read
 * with the mini-notation parser, so any step `$grid` plays reads here. The
 * grid writes a played step as its note with its velocity, then its marks
 * (`c3'3.5*2?0.5`), and gives each note of a stack the velocity
 * (`[c3'4,e3'4]`).
 */
import type { StepParam } from '../../shared/grid/gestures';
import type { GridStep } from '../../shared/grid/model';
import type { MiniAST } from '../dsl/miniNotation/ast';
import { parseMini } from '../dsl/miniNotation/parser';
import { noteName } from '../../shared/grid/pitch';
import { tonesOf } from './chords';
import { splitVoices } from './stepLayout';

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

/** Whether `text` is a step that plays: a `<…>` step plays when any of its
 *  loops does. */
export function isPlayed(text: string): boolean {
    const loops = readLoop(text);
    return loops
        ? loops.some(isPlayed)
        : text !== '-' && text !== '~' && text !== '_';
}

/** The steps of a `<…>` step with no marks of its own, in loop order; null
 *  for any other step. */
export function readLoop(text: string): string[] | null {
    if (!text.startsWith('<') || !text.endsWith('>')) {
        return null;
    }
    let depth = 0;
    for (let i = 0; i < text.length - 1; i++) {
        depth += text[i] === '<' || text[i] === '[' ? 1 : 0;
        depth -= text[i] === '>' || text[i] === ']' ? 1 : 0;
        if (depth === 0) {
            return null;
        }
    }
    const voices = splitVoices(text.slice(1, -1));
    return voices.length === 1 && voices[0].tokens.length > 0
        ? voices[0].tokens
        : null;
}

export function writeLoop(loops: string[]): string {
    return `<${loops.join(' ')}>`;
}

/** The step loop `loop` of `text` plays: an entry of a `<…>` step, else the
 *  step itself. */
export function loopEntry(text: string, loop: number): string {
    const loops = readLoop(text);
    return loops ? loops[loop % loops.length] : text;
}

/** `text` with the step loop `loop` plays set to `entry`. */
export function withLoopEntry(
    text: string,
    loop: number,
    entry: string,
): string {
    const loops = readLoop(text);
    if (!loops) {
        return entry;
    }
    loops[loop % loops.length] = entry;
    return writeLoop(loops);
}

/** `text` as a step playing `count` steps in turn, one per loop, from its
 *  own; 1 makes it the step its first loop plays. */
export function withLoops(text: string, count: number): string {
    const loops = readLoop(text) ?? [text];
    return count <= 1
        ? loops[0]
        : writeLoop(
              Array.from({ length: count }, (_, k) => loops[k % loops.length]),
          );
}

/** A step's ratchet (1–4) and chance (0–1) from its marks. */
export function marksOf(marks: string): { ratchet: number; chance: number } {
    const ratchet = /\*([234])/.exec(marks)?.[1];
    const chance = /\?(\d*\.?\d+)?/.exec(marks);
    return {
        chance: chance ? Number(chance[1] ?? 0.5) : 1,
        ratchet: ratchet ? Number(ratchet) : 1,
    };
}

function writeMarks(ratchet: number, chance: number): string {
    return (
        (ratchet > 1 ? `*${ratchet}` : '') +
        (chance < 1 ? `?${round(chance)}` : '')
    );
}

/** `step` with `param` set to `value`, or back to its default for null. */
export function withParam(
    step: PlayedStep,
    param: StepParam,
    value: number | null,
): PlayedStep {
    if (param === 'velocity') {
        return { ...step, velocity: value ?? FULL_VELOCITY };
    }
    const marks = marksOf(step.marks);
    if (param === 'ratchet') {
        marks.ratchet = value ?? 1;
    } else {
        marks.chance = value ?? 1;
    }
    return { ...step, marks: writeMarks(marks.ratchet, marks.chance) };
}

/** `text` as the grid's views draw it. */
export function gridStepOf(text: string): GridStep {
    const loops = readLoop(text);
    if (loops) {
        return { kind: 'loop', loops: loops.map(gridStepOf) };
    }
    const step = readStep(text);
    if (step.kind !== 'played') {
        return step;
    }
    return {
        kind: 'played',
        notes: step.notes.flatMap(tonesNamed),
        velocity: step.velocity,
        ...marksOf(step.marks),
    };
}

/** The notes `note` plays: each tone of a chord symbol, spelled as its root
 *  is, or the note itself. */
function tonesNamed(note: string): string[] {
    return note.includes(':')
        ? tonesOf(note).map((midi) => noteName(midi, /^[a-g]b/i.test(note)))
        : [note];
}
