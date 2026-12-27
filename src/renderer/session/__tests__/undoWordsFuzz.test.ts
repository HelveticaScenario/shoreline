import {
    applyEdits,
    misfitsIn,
    parseShoreline,
    type SourceEdit,
} from '@shoreline/lang';
import * as fc from 'fast-check';
import { expect, it } from 'vitest';
import {
    type AnyEdit,
    anyEdit,
    at,
    editOf,
    openTogether,
    type Written,
} from './undoTogether';

const PATCH =
    "a: $saw('c2 e2', { fm: 12, sync: 0.5 }).amp(34)\nb: $mix([$sine('d2'), 56])\nc: $tri('g2')\n";

const NUM_RUNS = Number(process.env.SHORELINE_FUZZ_RUNS ?? 400);
const SEED_ENV = process.env.SHORELINE_FUZZ_SEED ?? '20261227';
const PATH = process.env.SHORELINE_FUZZ_PATH;

/** What makes an edit of some text, in one go or more, by a number to pick with. */
const EDITS = {
    /** Writes a digit in a number, or a decimal behind it. */
    'add digit': (source, nth) => {
        const { end, start } = pickOf(source, /\d+(?:\.\d+)?/g, nth);
        const place = start + 1 + (nth % (end - start));
        return [edit(place, place, nth % 5 === 0 ? '.5' : `${(nth % 9) + 1}`)];
    },
    'change digit': (source, nth) => {
        const { start } = pickOf(source, /\d/g, nth);
        return [edit(start, start + 1, `${(nth % 9) + 1}`)];
    },
    comment: (source, nth) => {
        const { end, start } = pickOf(source, /^(?:\/\/ )?(?=.)/gm, nth);
        return [edit(start, end, start === end ? '// ' : '')];
    },
    'delete digit': (source, nth) => {
        const { start } = pickOf(source, /\d(?=\d)|(?<=\d)\d/g, nth);
        return [edit(start, start + 1, '')];
    },
    'delete line': (source, nth) => {
        const { end, start } = pickOf(source, /^.+\n/gm, nth);
        return [edit(start, end, '')];
    },
    /** Moves an entry or a method to the end of what it is in. */
    move: (source, nth) => {
        const { end, start } = pickOf(
            source,
            /[\w$]+: [\d.]+, (?=.*\})|\.\w+\([^()]*\)(?=\.)/g,
            nth,
        );
        const code = source.slice(start, end);
        const rest = source.slice(end);
        const to =
            end +
            (code.endsWith(', ') ? rest.indexOf(' }') : rest.search(/$/m));
        return [
            edit(to, to, code.replace(/^(.*), $/, ', $1')),
            edit(start, end, ''),
        ];
    },
    note: (source, nth) => {
        const { end, start } = pickOf(source, /(?<=')[^']+(?=')/g, nth);
        const name = `${'abcdefg'[nth % 7]}${nth % 6}`;
        return [
            nth % 3 === 0
                ? edit(start, start, `${name} `)
                : nth % 3 === 1
                  ? edit(end, end, ` ${name}`)
                  : edit(start, start + 1, name[0]),
        ];
    },
    /** Puts something else in place of a call, with its options. */
    replace: (source, nth) => {
        const { end, start } = pickOf(
            source,
            /\$\w+\((?:[^()]|\([^()]*\))*\)/g,
            nth,
        );
        return [edit(start, end, `$pulse('${'abcdefg'[nth % 7]}3')`)];
    },
    /** Puts a module around a number or a call. */
    wrap: (source, nth) => {
        const { end, start } = pickOf(
            source,
            /(?<=[(:[,] ?)(?:[\d.]+|\$\w+\([^()]*\))/g,
            nth,
        );
        return [edit(end, end, ')'), edit(start, start, '$abs(')];
    },
} satisfies Record<string, (source: string, nth: number) => Written[]>;

const edit = (start: number, end: number, added: string): Written => ({
    added,
    end,
    start,
});

class NoPlace extends Error {}

/** One of the places where a text has what `pattern` finds. */
function pickOf(source: string, pattern: RegExp, nth: number) {
    const found = at([...source.matchAll(pattern)], nth);
    if (!found) {
        throw new NoPlace();
    }
    return { end: found.index + found[0].length, start: found.index };
}

const anyChange = fc.oneof(
    fc.record({
        isApart: fc.boolean(),
        isUser: fc.boolean(),
        kind: fc.constantFrom(
            ...(Object.keys(EDITS) as (keyof typeof EDITS)[]),
        ),
        pick: fc.nat({ max: 200 }),
    }),
    anyEdit,
);
type AnyChange = typeof anyChange extends fc.Arbitrary<infer E> ? E : never;

/** The edits that a change makes in a text that can play before and after. */
function editsOf(source: string, change: AnyChange, count: number): Written[] {
    const { kind, pick } = change;
    let edits: readonly (Written | null)[];
    try {
        edits =
            kind in EDITS
                ? EDITS[kind as keyof typeof EDITS](source, pick)
                : [editOf(source, change as AnyEdit, count)];
    } catch (thrown) {
        if (thrown instanceof NoPlace) {
            return [];
        }
        throw thrown;
    }
    const made = edits.filter((each) => each !== null);
    const all = made.map(({ added, ...span }): SourceEdit => ({
        ...span,
        text: added,
    }));
    return wrongIn(applyEdits(source, all).text).length === 0 ? made : [];
}

/** What of a text cannot play, as it is or with the code in its comments. */
const wrongIn = (source: string): string[] =>
    [source, source.replaceAll(/^\/\/ /gm, '')].flatMap((each) => {
        const parsed = parseShoreline(each);
        return [
            ...parsed.broken.map(({ end, start }) => each.slice(start, end)),
            ...misfitsIn(parsed).map(({ kind }) => kind),
        ];
    });

const wordsOf = (source: string) =>
    source.match(/\d+(?:\.\d+)?(?![\w$])|[\w$]+/g) ?? [];

/** Has the user undo and redo, or both in turn, with edits before and between. */
function play(
    changes: readonly AnyChange[],
    steps: readonly (AnyChange | 'redo' | 'undo')[],
    isBoth: boolean,
    trace: string[],
): void {
    const { put, take, text } = openTogether(PATCH);
    const written = new Set(wordsOf(PATCH));
    const write = (change: AnyChange) => {
        const count = trace.length + 70;
        editsOf(text.toJSON(), change, count).forEach((each, k) =>
            put(each, { ...change, isApart: change.isApart && k === 0 }),
        );
        wordsOf(text.toJSON()).forEach((word) => written.add(word));
        trace.push(`${change.isUser ? 'user' : 'peer'}: ${text.toJSON()}`);
    };
    changes.forEach(write);
    for (const step of steps) {
        if (typeof step !== 'string') {
            write({ ...step, isUser: isBoth && step.isUser });
            continue;
        }
        const after = take(step, !(isBoth && trace.length % 2));
        trace.push(`${step}: ${after}`);
        expect(wrongIn(after)).toEqual([]);
        const all = [...written].join(' ');
        // What is left of a word that both wrote in can be a part of it.
        expect(wordsOf(after).filter((word) => !all.includes(word))).toEqual(
            [],
        );
    }
}

it.each([
    ['one', false],
    ['both', true],
])(
    'leaves code that can play and has no word that nobody wrote, as %s undo',
    async (_, isBoth) => {
        await fc.assert(
            fc.property(
                fc.array(anyChange, { maxLength: 8, minLength: 2 }),
                fc.array(
                    fc.oneof(
                        fc.constantFrom('undo', 'undo', 'redo'),
                        anyChange,
                    ),
                    { maxLength: 8, minLength: 1 },
                ),
                (changes, steps) => {
                    const trace: string[] = [];
                    try {
                        play(changes, steps, isBoth, trace);
                    } catch (cause) {
                        throw new Error(trace.join('\n'), { cause });
                    }
                },
            ),
            {
                numRuns: NUM_RUNS,
                path: PATH,
                seed: SEED_ENV === 'random' ? undefined : Number(SEED_ENV),
            },
        );
    },
    300_000,
);
