/**
 * Step notation: the subset of mini-notation a `$grid` plays and a grid can
 * write. A step string at N steps per cycle plays as `<steps>*N`, each comma
 * voice (a kit lane) looping at its own length.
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

export type GridMode = 'note' | 'kit';

/** The ratchets a step takes: `s*2`, `s*3` and `s*4`. */
const RATCHETS = [2, 3, 4];

/** Wire shape of a `$grid`'s steps, which the engine plays as `<steps>*N`. */
export interface StepPattern {
    __kind: 'StepPattern';
    ast: MiniAST;
    source: string;
    all_spans: Array<[number, number]>;
    steps_per_cycle: number;
    argument_span?: SourceSpan;
}

/** Wire shape of a kit-mode `$grid`: its steps, played in the default kit. */
export interface KitStepPattern {
    __kind: 'KitPattern';
    pattern: StepPattern;
    symbols: string[];
    argument_spans: SourceSpan[];
}

/**
 * The wire payload of a `$grid` playing `source` in `mode`. Throws a
 * `MiniParseError` naming the step-notation way to write anything outside
 * step notation.
 */
export function gridPattern(
    source: string,
    mode: GridMode,
    stepsPerCycle: number,
    argumentSpan?: SourceSpan,
): StepPattern | KitStepPattern {
    const steps: StepPattern = {
        __kind: 'StepPattern',
        all_spans: [],
        ast: { Sequence: [] },
        source,
        steps_per_cycle: stepsPerCycle,
    };
    if (source.trim() !== '') {
        const ast = parseMini(source);
        new StepCheck(source, mode).steps(ast);
        steps.ast =
            mode === 'kit' ? resolveKitAst(ast, source, DEFAULT_KIT) : ast;
        steps.all_spans = collectLeafSpans(ast);
    }
    if (argumentSpan) {
        steps.argument_span = argumentSpan;
    }
    if (mode === 'note') {
        return steps;
    }
    return {
        __kind: 'KitPattern',
        argument_spans: [argumentSpan ?? { end: 0, start: 0 }],
        pattern: steps,
        symbols: [...DEFAULT_KIT],
    };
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

function constant(
    ast: MiniASTF64 | MiniASTU32 | MiniASTI32 | null,
): number | undefined {
    return ast && 'Pure' in ast ? ast.Pure.node : undefined;
}

class StepCheck {
    constructor(
        private readonly source: string,
        private readonly mode: GridMode,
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
        const voices = 'Stack' in ast ? ast.Stack : [ast];
        if (this.mode === 'note' && voices.length > 1) {
            throw new MiniParseError(
                "`,` separates the voices of a kit-mode `$grid`: put notes that play together in one step, as in `[c3,e3]`, or set `{ mode: 'kit' }`",
            );
        }
        const voiceOf = new Map<string, number>();
        voices.forEach((voice, index) => {
            const items: Array<[MiniAST, number | null]> =
                'Sequence' in voice ? voice.Sequence : [[voice, null]];
            for (const [step, weight] of items) {
                if (weight !== null && this.mode === 'kit') {
                    throw this.refuse(
                        this.textOf(step) + ' _',
                        'a kit hit has no length, so leave out the `_`',
                    );
                }
                this.step(step, false);
            }
            if (this.mode === 'kit') {
                this.kitVoice(voice, index, voiceOf);
            }
        });
    }

    /** A kit voice plays one symbol, and no other voice plays it. */
    private kitVoice(
        voice: MiniAST,
        index: number,
        voiceOf: Map<string, number>,
    ): void {
        const symbols = new Set(words(voice));
        const [symbol, other] = symbols;
        if (other !== undefined) {
            throw new MiniParseError(
                `a kit voice plays one hit, but this one plays \`${symbol}\` and \`${other}\`: give \`${other}\` a voice of its own`,
            );
        }
        if (symbol === undefined) {
            return;
        }
        if (voiceOf.has(symbol)) {
            throw new MiniParseError(
                `\`${symbol}\` has two voices: write its steps in one`,
            );
        }
        voiceOf.set(symbol, index);
    }

    /** Check one step, or one note of a step's stack when `inStack`. */
    private step(ast: MiniAST, inStack: boolean): void {
        if ('Rest' in ast) {
            return;
        }
        if ('Pure' in ast) {
            this.atom(ast.Pure.node, ast);
            return;
        }
        if ('Velocity' in ast) {
            this.step(ast.Velocity[0], inStack);
            return;
        }
        if ('Degrade' in ast) {
            this.step(ast.Degrade[0], inStack);
            return;
        }
        if ('Fast' in ast) {
            const [inner, factor] = ast.Fast;
            if (!RATCHETS.includes(constant(factor) ?? NaN)) {
                throw this.refuse(
                    this.textOf(ast),
                    'a ratchet is `*2`, `*3` or `*4`; for more steps, raise `stepsPerCycle`',
                );
            }
            this.step(inner, inStack);
            return;
        }
        if ('SlowCat' in ast && !inStack) {
            for (const [loop, weight] of ast.SlowCat) {
                if (weight !== null) {
                    throw this.refuse(
                        this.textOf(ast),
                        'write the step each loop plays, as in `<c3 c3 e3>`',
                    );
                }
                this.step(loop, false);
            }
            return;
        }
        if ('FastCat' in ast && !inStack) {
            this.stack(ast);
            return;
        }
        throw this.refuse(this.textOf(ast), this.fixFor(ast));
    }

    /** `[c3,e3,g3]`: notes that play together, in note mode. */
    private stack(ast: { FastCat: Array<[MiniAST, number | null]> }): void {
        const [only, ...more] = ast.FastCat;
        const notes = only && 'Stack' in only[0] ? only[0].Stack : null;
        if (!notes || more.length > 0 || only[1] !== null) {
            throw this.refuse(
                this.textOf(ast),
                'give each note a step of its own, and raise `stepsPerCycle` for shorter steps',
            );
        }
        if (this.mode === 'kit') {
            throw this.refuse(
                this.textOf(ast),
                'each kit hit is a step of its own voice: put the hits in separate voices',
            );
        }
        for (const note of notes) {
            this.step(note, true);
        }
    }

    private atom(atom: AtomValue, ast: MiniAST): void {
        const isWord = atom !== 'Truthy' && 'Word' in atom;
        const isNote =
            atom === 'Truthy' ||
            'Number' in atom ||
            'Hz' in atom ||
            'Note' in atom ||
            'Chord' in atom;
        const text = this.textOf(ast);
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
            if (hits !== undefined && length !== undefined && length > 0) {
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
        if ('Sequence' in ast) {
            return 'write the steps out without `.`';
        }
        return 'write each step out, one note or rest per step';
    }

    private refuse(text: string, fix: string): MiniParseError {
        return new MiniParseError(`\`${text}\` isn't step notation: ${fix}`);
    }

    /** The source text a node was written as, with its brackets. */
    private textOf(ast: MiniAST): string {
        const spans = collectLeafSpans(ast);
        if (spans.length === 0) {
            return '';
        }
        let start = Math.min(...spans.map(([s]) => s));
        let end = Math.max(...spans.map(([, e]) => e));
        let open = 0;
        for (const char of this.source.slice(start, end)) {
            open += '[<('.includes(char) ? 1 : ']>)'.includes(char) ? -1 : 0;
        }
        while (start > 0 && '[<'.includes(this.source[start - 1])) {
            start--;
            open++;
        }
        while (end < this.source.length && !/[\s,]/.test(this.source[end])) {
            const char = this.source[end];
            if (']>)'.includes(char)) {
                if (open === 0) {
                    break;
                }
                open--;
            } else if ('[<'.includes(char)) {
                open++;
            } else if (char === '(') {
                if (open === 0) {
                    break;
                }
                open++;
            }
            end++;
        }
        return this.source.slice(start, end);
    }

    /** The whitespace-separated word around `index`. */
    private wordAt(index: number): string {
        const before = this.source.slice(0, index).search(/\S*$/);
        const after = this.source.slice(index).search(/[\s,]|$/);
        return this.source.slice(before, index + after);
    }
}
