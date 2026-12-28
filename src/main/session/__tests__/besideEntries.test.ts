import { describe, expect, it } from 'vitest';
import { textOf } from '../changes/changes';
import type { Tracked } from '../changes/items';
import { compose } from '../changes/needs';
import { type AuthoredEdit, written } from './writtenEdits';

/** Entries by letter: `a, b*` is `a` and `b`, with a `*` added to `b`'s value. */
type Entries = string;

/**
 * What replaces the code between the two `|`s, or the entry whose value has a
 * `*` added to it.
 */
type Edit = readonly [at: Entries, by: Entries] | Entries;

interface Case {
    readonly playing: Entries;
    readonly bob: Edit;
    /** What Fred does beside or to what Bob did. */
    readonly fredDoes: string;
    readonly fred: Edit;
    /** What the update of each plays, with nothing of the other's. */
    readonly bobs: Entries;
    readonly freds: Entries;
}

const CASES: readonly Case[] = [
    {
        bob: ['a||', ', b'],
        bobs: 'a, b',
        fred: ['b||', ', c'],
        fredDoes: 'adds one after a new one',
        freds: 'a, c',
        playing: 'a',
    },
    {
        bob: ['a||', ', b'],
        bobs: 'a, b',
        fred: ['a||', ', c'],
        fredDoes: 'adds one before a new one',
        freds: 'a, c',
        playing: 'a',
    },
    {
        bob: ['a||', ', b'],
        bobs: 'a, b',
        fred: ['||b', 'c, '],
        fredDoes: 'adds one before a new one, and its comma',
        freds: 'a, c',
        playing: 'a',
    },
    {
        bob: ['||a', 'b, '],
        bobs: 'b, a',
        fred: ['b||', ', c'],
        fredDoes: 'adds one after a new first one',
        freds: 'c, a',
        playing: 'a',
    },
    {
        bob: ['||a', 'b, '],
        bobs: 'b, a',
        fred: ['||b', 'c, '],
        fredDoes: 'adds one before a new first one',
        freds: 'c, a',
        playing: 'a',
    },
    {
        bob: ['a||', ', b, d'],
        bobs: 'a, b, d',
        fred: ['b||', ', c'],
        fredDoes: 'adds one between two new ones',
        freds: 'a, c',
        playing: 'a',
    },
    {
        bob: ['a||', ', b'],
        bobs: 'a, b',
        fred: 'a',
        fredDoes: 'changes the one before a new one',
        freds: 'a*',
        playing: 'a',
    },
    {
        bob: ['b||', ', c'],
        bobs: 'a, b, c',
        fred: ['a|, b|', ''],
        fredDoes: 'deletes the one before a new one',
        freds: 'a',
        playing: 'a, b',
    },
    {
        bob: ['b||', ', c'],
        bobs: 'a, b, c',
        fred: ['|b, |c', ''],
        fredDoes: 'deletes the one before a new one, and its comma',
        freds: 'a',
        playing: 'a, b',
    },
    {
        bob: ['a||', ', b'],
        bobs: 'a',
        fred: 'b',
        fredDoes: 'changes a new one',
        freds: 'a, b*',
        playing: 'a',
    },
    {
        bob: ['a||', ', b, c'],
        bobs: 'a, c',
        fred: 'b',
        fredDoes: 'changes one of two new ones',
        freds: 'a, b*',
        playing: 'a',
    },
    {
        bob: ['a||', ', b'],
        bobs: 'a',
        fred: ['a|, b|', ''],
        fredDoes: 'deletes a new one',
        freds: 'a',
        playing: 'a',
    },
    {
        bob: ['a||', ', b, c'],
        bobs: 'a, c',
        fred: ['a|, b|', ''],
        fredDoes: 'deletes one of two new ones',
        freds: 'a',
        playing: 'a',
    },
    {
        bob: 'a',
        bobs: 'a*, b',
        fred: 'b',
        fredDoes: 'changes the one after a changed one',
        freds: 'a, b*',
        playing: 'a, b',
    },
    {
        bob: 'a',
        bobs: 'a*',
        fred: ['a*||', ', b'],
        fredDoes: 'adds one after a changed one',
        freds: 'a, b',
        playing: 'a',
    },
    {
        bob: 'a',
        bobs: 'a',
        fred: 'a*',
        fredDoes: 'changes a changed one',
        freds: 'a**',
        playing: 'a',
    },
];

const ENTRY = /[a-d]\**/g;
const inList = (entries: Entries) => entries.replace(ENTRY, "'$&'");
const inConfig = (entries: Entries) =>
    entries.replace(/([a-d])\**/g, "$1: '$&'");

/** How each kind of list writes some entries. */
const LISTS: Record<string, (entries: Entries) => string> = {
    'a config': (entries) => `{ ${inConfig(entries)} }`,
    'a config in a config': (entries) =>
        `1, { p: { ${inConfig(entries)} }, q: 2 }`,
    'a config over lines': (entries) =>
        `{\n    ${inConfig(entries).replaceAll(', ', ',\n    ')},\n}`,
    'an array': (entries) => `[${inList(entries)}]`,
    'an array of configs': (entries) =>
        `[${entries.replace(ENTRY, "{ p: '$&' }")}]`,
    arguments: inList,
};

/** Code without its layout, or commas that no entry comes after. */
const bare = (code: string) =>
    code.replace(/\s/g, '').replace(/,(?=[)\]}])/g, '');

const cases = Object.entries(LISTS).flatMap(([list, write]) =>
    CASES.map((each) => ({ ...each, list, write })),
);

/** The edit of `live` that `edit` is where the entries are written by `write`. */
function editOf(
    author: string,
    live: string,
    edit: Edit,
    write: (entries: Entries) => string,
): AuthoredEdit {
    // An entry with nothing around it, as each kind of list writes it.
    const [before, after] = write('|').split('|');
    const entriesOf = (entries: Entries) =>
        write(entries).slice(
            before.length,
            write(entries).length - after.length,
        );
    const indexOf = (code: string) => {
        expect(live).toContain(code);
        return live.indexOf(code);
    };
    if (typeof edit === 'string') {
        const code = entriesOf(edit);
        const start = indexOf(code) + code.lastIndexOf("'");
        return { author, end: start, start, text: '*' };
    }
    const [from, code, to] = entriesOf(edit[0]).split('|');
    const start = indexOf(from + code + to) + from.length;
    return {
        author,
        end: start + code.length,
        start,
        text: entriesOf(edit[1]),
    };
}

describe.each([
    ['typed', true],
    ['pasted', false],
])('an edit to a list beside one of someone else, %s', (_, isTyped) => {
    it.each(cases)(
        '$fredDoes in $list',
        ({ bob, bobs, fred, freds, playing, write }) => {
            const patch = (entries: Entries) => `x: $f(${write(entries)})`;
            const first = editOf('bob', patch(playing), bob, write);
            const live = textOf(written(patch(playing), [first], isTyped));
            const second = editOf('fred', live, fred, write);
            const state = written(patch(playing), [first, second], isTyped);
            const plays = (author: string) => {
                const { needs, source } = compose(state, author);
                expect(needs).toEqual([]);
                return bare(source ?? '');
            };
            expect(plays('bob')).toBe(bare(patch(bobs)));
            expect(plays('fred')).toBe(bare(patch(freds)));
        },
    );
});

it.each([
    ['an array', '[]', '[1]', '[1, 2]', '[2]'],
    ['a config', '{}', '{a: 1}', '{a: 1, b: 2}', '{ b: 2}'],
])(
    'an entry after the first one of someone else in %s plays without it',
    (_, playing, first, both, second) => {
        const patch = (code: string) => `x: $f(${code})`;
        const state = oneAfter(patch, playing, first, both);
        expect(compose(state, 'bob')).toMatchObject({
            needs: [],
            source: patch(first),
        });
        expect(compose(state, 'fred')).toMatchObject({
            needs: [],
            source: patch(second),
        });
    },
);

it('an argument after the first one of someone else needs that one', () => {
    const patch = (code: string) => `x: $f(${code})`;
    const state = oneAfter(patch, '$g()', '$g(1)', '$g(1, 2)');
    expect(compose(state, 'bob')).toMatchObject({
        needs: [],
        source: patch('$g(1)'),
    });
    expect(compose(state, 'fred')).toMatchObject({
        needs: [{ author: 'bob', what: 'x' }],
        source: patch('$g(1, 2)'),
    });
});

/** Where Bob types what `first` has in `playing`, and Fred what `both` has after it. */
function oneAfter(
    patch: (code: string) => string,
    playing: string,
    first: string,
    both: string,
): Tracked {
    const at = patch(playing).length - 2;
    const one = first.slice(playing.length - 1, -1);
    const two = both.slice(first.length - 1, -1);
    const next = at + one.length;
    return written(
        patch(playing),
        [
            { author: 'bob', end: at, start: at, text: one },
            { author: 'fred', end: next, start: next, text: two },
        ],
        true,
    );
}
