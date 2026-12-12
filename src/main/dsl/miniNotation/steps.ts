/**
 * Step notation: the subset of mini-notation a `$grid` plays and a grid can
 * write. A `$grid` string is `<steps>*N`, mini-notation that plays N steps to
 * a cycle, each comma voice (a kit lane) looping at its own length.
 */
import type { SourceSpan } from '@shoreline/lang';
import type {
    AtomValue,
    MiniAST,
    MiniASTF64,
    MiniASTI32,
    MiniASTU32,
} from './ast';
import { collectLeafSpans } from './collectLeafSpans';
import { DEFAULT_KIT, resolveKitAst } from './kit';
import { MiniParseError, parseMini } from './parser';
import {
    readGridGroups,
    readGridText,
    splitVoices,
    type GridGroup,
} from '../../grid/stepLayout';
import { leadingTiesAsRests, wrapLeadingTies } from './wrappedTie';

export type GridMode = 'note' | 'kit';

/** The ratchets a step takes: `s*2`, `s*3` and `s*4`. */
const RATCHETS = [2, 3, 4];

/** The most steps per cycle a `$grid` plays. */
export const MAX_STEPS_PER_CYCLE = 256;

/** The longest euclidean rhythm a refusal writes out. */
const MAX_WRITTEN_EUCLID = 32;

/** A number not glued to a word: a velocity, a chance or a numeric note. */
const NUMBER = /(?<![\w.])-?\d*\.\d+/g;

/** Where a step's parts are, as `StepCheck.step` walks into it. */
interface StepPlace {
    /** Inside a `<…>` loop. */
    loop: boolean;
    /** The ratchet and chance the step already has. */
    marks: ReadonlySet<'Fast' | 'Degrade'>;
}

const STEP: StepPlace = { loop: false, marks: new Set() };

/** Wire shape of a `$grid`'s string, which the engine plays as written. */
export interface StepPattern {
    __kind: 'StepPattern';
    ast: MiniAST;
    source: string;
    all_spans: Array<[number, number]>;
    argument_span?: SourceSpan;
    /** Cycles `ast` plays late, as numerator and denominator: steps that
     *  start with `_` play from the note held into them. */
    late?: [number, number];
}

/** Wire shape of a kit-mode `$grid`: its steps, played in the default kit. */
export interface KitStepPattern {
    __kind: 'KitPattern';
    pattern: StepPattern;
    symbols: string[];
    argument_spans: SourceSpan[];
}

/** Wire shape of a note-mode `$grid` with a scale: its steps, read as
 *  degrees of `scale`. */
export interface ScaleStepPattern {
    __kind: 'ScalePattern';
    pattern: StepPattern;
    scale: string;
    argument_spans: SourceSpan[];
}

/** Wire shape of a note-mode `$grid` with a struct: its steps, sampled at
 *  each `x` of `bool_pattern`. */
export interface StructStepPattern {
    __kind: 'StructPattern';
    pattern: StepPattern | ScaleStepPattern;
    bool_pattern: {
        ast: MiniAST;
        source: string;
        all_spans: Array<[number, number]>;
    };
    argument_spans: SourceSpan[];
}

export type GridPattern =
    StepPattern | KitStepPattern | ScaleStepPattern | StructStepPattern;

export interface GridPatternOptions {
    /** Where the steps string is written. */
    span?: SourceSpan;
    /** Note mode: the scale the steps are degrees of. */
    scale?: string;
    /** Note mode: the `<x - x x>*N` struct that samples the steps; an empty
     *  one samples nothing, so every step plays. */
    struct?: string;
    /** Where the struct string is written. */
    structSpan?: SourceSpan;
}

/** The span of a source the caller gave no span for. */
const NOWHERE: SourceSpan = { end: 0, start: 0 };

/**
 * The wire payload of a `$grid` playing `source` in `mode`. Throws a
 * `MiniParseError` naming the step-notation way to write anything outside
 * step notation.
 */
export function gridPattern(
    source: string,
    mode: GridMode,
    { scale, span: argumentSpan, struct, structSpan }: GridPatternOptions = {},
): GridPattern {
    const steps: StepPattern = {
        __kind: 'StepPattern',
        all_spans: [],
        ast: { Sequence: [] },
        source,
    };
    if (source.trim() !== '') {
        checkSteps(source, mode, scale === undefined ? 'notes' : 'degrees');
        const { held, ties } = heldIntoStart(source, mode);
        const ast = parseMini(held);
        steps.ast =
            mode === 'kit' ? resolveKitAst(ast, source, DEFAULT_KIT) : ast;
        steps.all_spans = collectLeafSpans(ast);
        if (ties > 0) {
            const text = readGridText(source);
            const wrapped = wrapLeadingTies(
                ast,
                ties,
                text?.stepsPerCycle ?? 1,
            );
            steps.ast = wrapped.ast;
            steps.late = wrapped.late;
        }
    }
    if (argumentSpan) {
        steps.argument_span = argumentSpan;
    }
    if (mode === 'note') {
        const notes: StepPattern | ScaleStepPattern =
            scale === undefined
                ? steps
                : {
                      __kind: 'ScalePattern',
                      argument_spans: [argumentSpan ?? NOWHERE],
                      pattern: steps,
                      scale,
                  };
        if (struct === undefined || struct.trim() === '') {
            return notes;
        }
        checkSteps(struct, mode, 'struct');
        const ast = parseMini(struct);
        return {
            __kind: 'StructPattern',
            argument_spans: [argumentSpan ?? NOWHERE, structSpan ?? NOWHERE],
            bool_pattern: {
                all_spans: collectLeafSpans(ast),
                ast,
                source: struct,
            },
            pattern: notes,
        };
    }
    return {
        __kind: 'KitPattern',
        argument_spans: [argumentSpan ?? NOWHERE],
        pattern: steps,
        symbols: [...DEFAULT_KIT],
    };
}

/** Note mode: `source` with the `_` steps it starts with written as rests,
 *  which `wrapLeadingTies` holds the last note through, and how many. */
function heldIntoStart(
    source: string,
    mode: GridMode,
): { held: string; ties: number } {
    const text = readGridText(source);
    if (mode !== 'note' || !text) {
        return { held: source, ties: 0 };
    }
    const { text: steps, ties } = leadingTiesAsRests(text.steps);
    return { held: text.head + steps + text.tail, ties };
}

/** What a note-mode step plays: notes, degrees of a scale, or a struct's
 *  `x`. */
type StepAtoms = 'notes' | 'degrees' | 'struct';

/** Check that `source` is `<steps>*N` with steps in step notation, playing
 *  `atoms` in note mode; in kit mode, one `<steps>*N` or more between
 *  commas, each playing its lanes at its own N. */
function checkSteps(source: string, mode: GridMode, atoms: StepAtoms): void {
    const text = readGridText(source);
    const groups =
        mode === 'kit' ? readGridGroups(source) : text && [{ offset: 0, text }];
    const example =
        mode === 'kit'
            ? "'<bd - sd ->*16' or '<bd - sd ->*16, <ch ch ch>*12'"
            : atoms === 'struct'
              ? "'<x - x x>*16'"
              : "'<c3 - e3 ->*16'";
    if (!groups) {
        throw new MiniParseError(
            `write the steps as <steps>*N, N steps to a cycle, as in ${example}`,
            0,
            source.length,
        );
    }
    for (const group of groups) {
        checkGroup(source, group, mode, atoms);
    }
}

/** Check one `<steps>*N` of `source`. */
function checkGroup(
    source: string,
    { offset: start, text }: GridGroup,
    mode: GridMode,
    atoms: StepAtoms,
): void {
    if (text.stepsPerCycle < 1 || text.stepsPerCycle > MAX_STEPS_PER_CYCLE) {
        const end = start + text.head.length + text.steps.length;
        throw new MiniParseError(
            `play 1 to ${MAX_STEPS_PER_CYCLE} steps to a cycle, not ${text.stepsPerCycle}`,
            end,
            end + text.tail.trimEnd().length,
        );
    }
    if (text.steps.trim() === '') {
        return;
    }
    const offset = start + text.head.length;
    try {
        const steps =
            mode === 'note' && atoms !== 'struct'
                ? leadingTiesAsRests(text.steps).text
                : text.steps;
        new StepCheck(text.steps, mode, atoms).steps(parseMini(steps));
    } catch (error) {
        if (error instanceof MiniParseError && error.start !== undefined) {
            throw new MiniParseError(
                error.message,
                error.start + offset,
                (error.end ?? error.start) + offset,
            );
        }
        throw error;
    }
}

/** The hits of `pulses` spread over `steps`, as mini-notation's `(p,s,r)`. */
function euclid(pulses: number, steps: number, rotation: number): boolean[] {
    let groups: boolean[][] = [
        ...Array.from({ length: Math.min(pulses, steps) }, () => [true]),
        ...Array.from({ length: Math.max(steps - pulses, 0) }, () => [false]),
    ];
    let ones = Math.min(pulses, steps);
    let rests = groups.length - ones;
    while (Math.min(ones, rests) > 1) {
        const paired = Math.min(ones, rests);
        groups = [
            ...groups
                .slice(0, paired)
                .map((group, i) => [
                    ...group,
                    ...groups[groups.length - paired + i],
                ]),
            ...groups.slice(paired, groups.length - paired),
        ];
        [ones, rests] = [paired, Math.abs(ones - rests)];
    }
    const hits = groups.flat();
    const shift = ((rotation % steps) + steps) % steps;
    return hits.map((_, i) => hits[(i - shift + steps) % steps]);
}

/** The words a step tree plays, in source order. */
function words(ast: unknown): string[] {
    if (Array.isArray(ast)) {
        return ast.flatMap(words);
    }
    if (typeof ast !== 'object' || ast === null) {
        return [];
    }
    if ('Word' in ast) {
        return [(ast as { Word: string }).Word];
    }
    return Object.values(ast).flatMap(words);
}

const SUBDIVIDE =
    'give each note a step of its own, and raise N in `<…>*N` for shorter steps';

/** 1 for an opening bracket, -1 for a closing one, else 0. */
function bracketStep(char: string): number {
    return '[<{('.includes(char) ? 1 : ']>})'.includes(char) ? -1 : 0;
}

/** Where the bracket opened at `at` closes, or -1. */
function closerOf(source: string, at: number): number {
    let depth = 0;
    for (let i = at; i < source.length; i++) {
        depth += bracketStep(source[i]);
        if (depth === 0) {
            return i;
        }
    }
    return -1;
}

function constant(
    ast: MiniASTF64 | MiniASTU32 | MiniASTI32 | null,
): number | undefined {
    return ast && 'Pure' in ast ? ast.Pure.node : undefined;
}

class StepCheck {
    constructor(
        private readonly source: string,
        private readonly mode: GridMode,
        private readonly atoms: StepAtoms = 'notes',
    ) {}

    /** Check a whole steps string: its voices and their steps. */
    steps(ast: MiniAST): void {
        const at = this.source.indexOf('@');
        if (at >= 0) {
            throw this.refuse(
                this.wordAt(at),
                'hold a step into the next with `_`, as in `c3 _`',
            );
        }
        if (this.source.replace(NUMBER, '').includes('.')) {
            throw this.refuse('.', 'write the steps out without `.`');
        }
        const voices = 'Stack' in ast ? ast.Stack : [ast];
        if (this.mode === 'note' && voices.length > 1) {
            throw new MiniParseError(
                "`,` separates the voices of a kit-mode `$grid`: put notes that play together in one step, as in `[c3,e3]`, or set `{ mode: 'kit' }`",
            );
        }
        const kitSymbols = new Set<string>();
        const lengths = voices.map((voice) => {
            const items: Array<[MiniAST, number | null]> =
                'Sequence' in voice ? voice.Sequence : [[voice, null]];
            for (const [step, weight] of items) {
                if (weight !== null && this.mode === 'kit') {
                    throw this.refuse(
                        this.textOf(step) + ' _',
                        'a kit hit has no length, so leave out the `_`',
                    );
                }
                this.step(step, STEP);
            }
            if (this.mode === 'kit') {
                this.kitVoice(voice, kitSymbols);
            }
            return items.reduce((n, [, weight]) => n + (weight ?? 1), 0);
        });
        this.written(lengths);
    }

    /**
     * The grid reads the steps string by its words: each comma voice a list
     * of steps, one word each. `lengths` are the steps of each voice as
     * parsed, which those words must match.
     */
    private written(lengths: number[]): void {
        const voices = splitVoices(this.source);
        if (voices.length !== lengths.length) {
            throw new MiniParseError(
                "a `,` inside brackets isn't a voice of its own: write the voices side by side, as in `bd - -, - sd -`",
            );
        }
        voices.forEach((tokens, v) => {
            if (tokens.length !== lengths[v]) {
                throw this.refuse(
                    tokens.join(' '),
                    "write each step as one word, its marks against it, as in `c3'4*2?0.5`",
                );
            }
        });
    }

    /** A kit voice plays one symbol, and no other voice plays it. */
    private kitVoice(voice: MiniAST, taken: Set<string>): void {
        const symbols = new Set(words(voice));
        const [symbol, other] = symbols;
        if (other !== undefined) {
            throw new MiniParseError(
                `a kit voice plays one hit, but this one plays \`${symbol}\` and \`${other}\`: give \`${other}\` a voice of its own`,
            );
        }
        if (symbol === undefined) {
            throw new MiniParseError(
                'a kit voice plays its hit at least once: leave out a voice of rests',
            );
        }
        if (taken.has(symbol)) {
            throw new MiniParseError(
                `\`${symbol}\` has two voices: write its steps in one`,
            );
        }
        taken.add(symbol);
    }

    /** Check one step, at `place` within the step it is part of. */
    private step(ast: MiniAST, place: StepPlace): void {
        if ('Rest' in ast) {
            return;
        }
        if ('Pure' in ast) {
            this.atom(ast.Pure.node, ast);
            return;
        }
        if ('Velocity' in ast) {
            this.step(ast.Velocity[0], place);
            return;
        }
        if ('Degrade' in ast || 'Fast' in ast) {
            const mark = 'Degrade' in ast ? 'Degrade' : 'Fast';
            if (place.marks.has(mark)) {
                throw this.refuse(
                    this.textOf(ast),
                    'a step takes one ratchet and one chance, as in `c3*2?0.5`',
                );
            }
            place = { ...place, marks: new Set([...place.marks, mark]) };
        }
        if ('Degrade' in ast) {
            this.step(ast.Degrade[0], place);
            return;
        }
        if ('Fast' in ast) {
            const [inner, factor] = ast.Fast;
            if (!RATCHETS.includes(constant(factor) ?? NaN)) {
                throw this.refuse(
                    this.textOf(ast),
                    'a ratchet is `*2`, `*3` or `*4`; for more steps, raise N in `<…>*N`',
                );
            }
            this.step(inner, place);
            return;
        }
        if ('SlowCat' in ast) {
            if (place.loop) {
                throw this.refuse(
                    this.textOf(ast),
                    'write the step each loop plays, as in `<c3 c3 e3>`',
                );
            }
            for (const [loop, weight] of ast.SlowCat) {
                if (weight !== null) {
                    throw this.refuse(
                        this.textOf(ast),
                        'write the step each loop plays, as in `<c3 c3 e3>`',
                    );
                }
                this.step(loop, { ...place, loop: true });
            }
            return;
        }
        if ('FastCat' in ast) {
            this.stack(ast);
            return;
        }
        if ('Sequence' in ast) {
            throw this.refuse(this.textOf(ast), SUBDIVIDE);
        }
        throw this.refuse(this.textOf(ast), this.fixFor(ast));
    }

    /** `[c3,e3,g3]`: notes that play together, in note mode. Its ratchet,
     *  chance and velocity mark the stack, or each note its velocity. */
    private stack(ast: { FastCat: Array<[MiniAST, number | null]> }): void {
        const [only, ...more] = ast.FastCat;
        const notes = only && 'Stack' in only[0] ? only[0].Stack : null;
        if (!notes || more.length > 0 || only[1] !== null) {
            throw this.refuse(this.textOf(ast), SUBDIVIDE);
        }
        if (this.mode === 'kit') {
            throw this.refuse(
                this.textOf(ast),
                'each kit hit is a step of its own voice: put the hits in separate voices',
            );
        }
        for (const note of notes) {
            const pure = 'Velocity' in note ? note.Velocity[0] : note;
            if ('Sequence' in pure) {
                throw this.refuse(this.textOf(pure), SUBDIVIDE);
            }
            if (!('Pure' in pure)) {
                throw this.refuse(
                    this.textOf(note),
                    'a stack holds notes, as in `[c3,e3]`; mark the stack, as in `[c3,e3]*2`',
                );
            }
            this.atom(pure.Pure.node, pure);
        }
    }

    private atom(atom: AtomValue, ast: MiniAST): void {
        const isWord = atom !== 'Truthy' && 'Word' in atom;
        const text = this.textOf(ast);
        if (this.atoms === 'struct') {
            if (atom !== 'Truthy') {
                throw new MiniParseError(
                    `\`${text}\` isn't a struct step: a struct step is \`x\` or a rest`,
                );
            }
            return;
        }
        if (this.atoms === 'degrees') {
            if (atom !== 'Truthy' && !('Number' in atom || 'Altered' in atom)) {
                throw new MiniParseError(
                    `\`${text}\` isn't a degree: with a scale, a step is a degree of it, such as \`0\`, \`2\` or \`4+\``,
                );
            }
            return;
        }
        const isNote =
            atom === 'Truthy' ||
            'Number' in atom ||
            'Hz' in atom ||
            'Note' in atom ||
            'Chord' in atom;
        if (this.mode === 'note' && !isNote) {
            throw new MiniParseError(
                isWord
                    ? `\`${text}\` names a kit hit: give this \`$grid\` \`{ mode: 'kit' }\``
                    : `\`${text}\` isn't step notation: a step is a note, such as \`c3\`, \`c3:M7\` or \`x\``,
            );
        }
        if (this.mode === 'kit' && !isWord) {
            throw new MiniParseError(
                `a kit step is its voice's hit (${DEFAULT_KIT.join(' ')}) or a rest, not \`${text}\``,
            );
        }
    }

    /** How to write `ast` in step notation. */
    private fixFor(ast: MiniAST): string {
        if ('Euclidean' in ast) {
            const { pattern, pulses, rotation, steps } = ast.Euclidean;
            const hits = constant(pulses);
            const length = constant(steps);
            if (
                hits !== undefined &&
                length !== undefined &&
                length > 0 &&
                length <= MAX_WRITTEN_EUCLID
            ) {
                const hit = this.textOf(pattern);
                const written = euclid(hits, length, constant(rotation) ?? 0)
                    .map((on) => (on ? hit : '-'))
                    .join(' ');
                return `write it out as \`${written}\``;
            }
            return 'write its hits out as steps';
        }
        if ('Slow' in ast) {
            return 'hold a step into the next with `_`, as in `c3 _`';
        }
        if ('Replicate' in ast) {
            return 'write each step out, as in `c3 c3`';
        }
        if ('RandomChoice' in ast) {
            return '`?` gives a step a chance to play, as in `c3?0.5`';
        }
        return 'write each step out, one note or rest per step';
    }

    private refuse(text: string, fix: string): MiniParseError {
        return new MiniParseError(`\`${text}\` isn't step notation: ${fix}`);
    }

    /**
     * The source text a node was written as: its leaves, the brackets they
     * open or close, any bracket holding only this node, and its marks.
     */
    private textOf(ast: MiniAST): string {
        const spans = collectLeafSpans(ast);
        if (spans.length === 0) {
            return '';
        }
        const { source } = this;
        let start = Math.min(...spans.map(([s]) => s));
        let end = Math.max(...spans.map(([, e]) => e));
        let depth = 0;
        let lowest = 0;
        for (const char of source.slice(start, end)) {
            depth += bracketStep(char);
            lowest = Math.min(lowest, depth);
        }
        for (let unopened = -lowest; unopened > 0 && start > 0;) {
            unopened -= bracketStep(source[--start]);
        }
        for (
            let unclosed = depth - lowest;
            unclosed > 0 && end < source.length;
        ) {
            unclosed += bracketStep(source[end++]);
        }
        while (start > 0 && bracketStep(source[start - 1]) === 1) {
            const closer = closerOf(source, start - 1);
            if (closer < 0 || /[\s,]/.test(source.slice(end, closer))) {
                break;
            }
            start--;
            end = closer + 1;
        }
        while (end < source.length && !/[\s,[\]<>{}()]/.test(source[end])) {
            end++;
        }
        return source.slice(start, end);
    }

    /** The whitespace-separated word around `index`. */
    private wordAt(index: number): string {
        const before = this.source.slice(0, index).search(/\S*$/);
        const after = this.source.slice(index).search(/[\s,]|$/);
        return this.source.slice(before, index + after);
    }
}
