import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { type State, textOf } from '../changes/changes';
import type { Tracked } from '../changes/items';
import { mergedIn } from '../changes/merging';
import { Timeline } from '../changes/moments';
import { compose } from '../changes/needs';
import { readPatch } from '../changes/patches';
import { type AuthoredEdit, paramResolver, written } from './writtenEdits';

const PEERS = ['ana', 'ben', 'cy'] as const;
const PATCH = [
    "a: $saw('c2', { fm: 1, pw: 2 }).lpf(800)",
    "b: $mix([$sine('e4'), $noise()])",
    "c: $saw('c3', {\n    fm: 3,\n    pw: 4,\n})",
    'd: $noise()',
    'e: $noise().amp(2)',
    '',
].join('\n');

const NUM_RUNS = Number(process.env.SHORELINE_FUZZ_RUNS ?? 300);
const SEED = Number(process.env.SHORELINE_FUZZ_SEED ?? 20261226);

/** What each kind of edit replaces in the patch, and what with. */
const KINDS = {
    comment: [/^/gm, '// '],
    cut: [/\w+|[^\w\s]/g, ''],
    'delete line': [/^.*\n/gm, ''],
    'delete method': [/\.\w+\([^()]*\)/g, ''],
    line: [/^/gm, 'z: $tri(6)\n'],
    method: [/(?<=\)\n?)$/gm, '.amp(9)'],
    option: [/(?<=\{\s+)/g, 'sync: 5, '],
    value: [/\d+(?=[,\s)])/g, '7'],
} as const;

const anyEdit = fc.record({
    author: fc.constantFrom(...PEERS),
    kind: fc.constantFrom(...(Object.keys(KINDS) as (keyof typeof KINDS)[])),
    pick: fc.nat({ max: 60 }),
});
type Edit = typeof anyEdit extends fc.Arbitrary<infer T> ? T : never;

/** An edit where it is in a text. */
function placed(source: string, { author, kind, pick }: Edit): AuthoredEdit {
    const [replaced, text] = KINDS[kind];
    const places = [...source.matchAll(replaced)];
    const { 0: gone, index: start } = places[pick % places.length] ?? {
        0: '',
        index: 0,
    };
    return { author, end: start + gone.length, start, text };
}

/** A state once someone makes an edit to it. */
function edited(state: State, made: AuthoredEdit): Tracked {
    const buffer = new Timeline(state, paramResolver);
    buffer.write({ ...made, kind: 'typing' });
    return buffer.state;
}

/** The update that each would get, less its layout, and whose edits it needs. */
const updatesIn = (state: Tracked) =>
    PEERS.map((who) => {
        const { needs, source } = compose(state, who);
        const code = source?.replaceAll(/\s+/g, '');
        return [who, code, needs.map(({ author }) => author)];
    });

/** An edit as it is once another, which is apart from it, is made first. */
function shifted(made: AuthoredEdit, first: AuthoredEdit): AuthoredEdit {
    const by =
        first.start < made.start
            ? first.text.length - (first.end - first.start)
            : 0;
    return { ...made, end: made.end + by, start: made.start + by };
}

const isApart = (one: AuthoredEdit, other: AuthoredEdit) =>
    one.end < other.start || other.end < one.start;

describe('edits merged into a state with another elsewhere', () => {
    it('are what making them there gives', async () => {
        let merged = 0;
        await fc.assert(
            fc.property(
                fc.array(anyEdit, { maxLength: 4 }),
                anyEdit,
                fc.array(anyEdit, { maxLength: 4, minLength: 1 }),
                (before, one, others) => {
                    let was = written(PATCH, [], false);
                    for (const each of before) {
                        was = edited(was, placed(textOf(was), each));
                    }
                    let elsewhere = placed(textOf(was), one);
                    let now = edited(was, elsewhere);
                    for (const each of others) {
                        const made = placed(textOf(was), each);
                        if (!isApart(made, elsewhere)) {
                            return;
                        }
                        const after = edited(was, made);
                        const state = mergedIn(was, after, now);
                        if (!state) {
                            return;
                        }
                        merged++;
                        const there = edited(now, shifted(made, elsewhere));
                        const both = { ...state, followed: there.followed };
                        expect(textOf(both)).toBe(textOf(there));
                        // Whose code that does not parse is depends on what else does not.
                        const isRead = [was, after, now].every(
                            (text) =>
                                readPatch(textOf(text)).broken.length === 0,
                        );
                        if (isRead) {
                            expect(updatesIn(both)).toEqual(updatesIn(there));
                        }
                        elsewhere = shifted(elsewhere, made);
                        [was, now] = [after, both];
                    }
                },
            ),
            { numRuns: NUM_RUNS, seed: SEED },
        );
        expect(merged).toBeGreaterThan(NUM_RUNS / 10);
    });
});
