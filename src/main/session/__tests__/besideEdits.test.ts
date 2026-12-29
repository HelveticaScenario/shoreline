import { describe, expect, it } from 'vitest';
import type { TextEdit } from '../changes/changes';
import { compose } from '../changes/needs';
import { type AuthoredEdit, written } from './writtenEdits';

/** What plays, code Ana adds before some of it, and code Ben replaces in it. */
interface Buffer {
    readonly playing: string;
    readonly adds: readonly (readonly [before: string, text: string])[];
    readonly replaces: readonly (readonly [code: string, text: string])[];
}

const END = '';

const BUFFERS: Record<string, Buffer> = {
    'a chain': {
        adds: [
            ['.lpf', '.hpf(100)'],
            ['lpf', 'hpf(100).'],
            ['.amp', '.hpf(100)'],
            ['amp', 'hpf(100).'],
            ['\nlead', '.hpf(100)'],
        ],
        playing: "x: $saw('c2').lpf(800).amp(2)\nlead: $sine('e4')",
        replaces: [
            ['.lpf(800)', ''],
            ['lpf(800).', ''],
            ['.amp(2)', ''],
            ['.amp(2)', '.gain(3)'],
            ['800', '900'],
            ['(2)', '(3)'],
            ['lpf', 'bpf'],
            ['amp', 'gain'],
        ],
    },
    lines: {
        adds: [
            ['a:', "pad: $tri('d1')\n"],
            ['b:', "pad: $tri('d1')\n"],
            ['\nb:', "\npad: $tri('d1')"],
            ['c:', "pad: $tri('d1')\n"],
            [END, "\npad: $tri('d1')"],
        ],
        playing: "a: $saw('a1')\nb: $saw('b1')\nc: $saw('c1')",
        replaces: [
            ["a: $saw('a1')\n", ''],
            ["b: $saw('b1')\n", ''],
            ["\nb: $saw('b1')", ''],
            ["\nc: $saw('c1')", ''],
            ["'b1'", "'g1'"],
            ['c:', 'cc:'],
            ['b: ', '// b: '],
        ],
    },
    'lines that each end in a line break': {
        adds: [
            ['a:', "pad: $tri('d1')\n"],
            ['b:', "pad: $tri('d1')\n"],
            [END, "pad: $tri('d1')\n"],
            [END, "pad: $tri('d1')"],
        ],
        playing: "a: $saw('a1')\nb: $saw('b1')\n",
        replaces: [
            ["a: $saw('a1')\n", ''],
            ["b: $saw('b1')\n", ''],
            ["\nb: $saw('b1')", ''],
            ["'b1'", "'g1'"],
            ['b: ', '// b: '],
        ],
    },
    'the elements of an array': {
        adds: [
            ["$saw('a", "$pulse('d'), "],
            ["$sine('b", "$pulse('d'), "],
            [", $sine('b", ", $pulse('d')"],
            ['$tri', "$pulse('d'), "],
            ['])', ", $pulse('d')"],
        ],
        playing: "x: $mix([$saw('a'), $sine('b'), $tri('c')])",
        replaces: [
            ["$saw('a'), ", ''],
            [", $sine('b')", ''],
            ["$sine('b'), ", ''],
            [", $tri('c')", ''],
            ["'b'", "'g'"],
        ],
    },
    'the params of an object': {
        adds: [
            ['attack', 'sustain: 3, '],
            ['decay', 'sustain: 3, '],
            [', decay', ', sustain: 3'],
            ['release', 'sustain: 3, '],
            [' })', ', sustain: 3'],
        ],
        playing: "x: $saw('a').adsr({ attack: 0.1, decay: 0.2, release: 1 })",
        replaces: [
            ['attack: 0.1, ', ''],
            [', decay: 0.2', ''],
            ['decay: 0.2, ', ''],
            [', release: 1', ''],
            ['0.2', '0.4'],
            ['0.1', '0.3'],
        ],
    },
};

const made = (text: string, { end, start, text: added }: TextEdit) =>
    text.slice(0, start) + added + text.slice(end);

const cases = Object.values(BUFFERS).flatMap(({ adds, playing, replaces }) =>
    adds.flatMap(([before, added]) =>
        replaces.map(([code, text]) => {
            const at = before ? playing.indexOf(before) : playing.length;
            const ana = { author: 'ana', end: at, start: at, text: added };
            const benIn = (seen: string): AuthoredEdit => {
                const start = seen.indexOf(code);
                return { author: 'ben', end: start + code.length, start, text };
            };
            return {
                ana,
                ben: benIn(playing),
                benLater: benIn(made(playing, ana)),
                playing,
            };
        }),
    ),
);

/** Whether `text` is `playing` with `added` somewhere in it. */
const isWith = (text: string, playing: string, added: string) =>
    Array.from({ length: playing.length + 1 }, (_, at) =>
        made(playing, { end: at, start: at, text: added }),
    ).includes(text);

describe.each([
    ['typed', true],
    ['pasted', false],
])('code that is %s beside code someone else edits', (_, isTyped) => {
    it.each(cases)(
        "is only its own performer's when it was there first: $ana.text, $ben",
        ({ ana, ben, benLater, playing }) => {
            const state = written(playing, [ana, benLater], isTyped);
            expect(compose(state, 'ana')).toMatchObject({
                needs: [],
                source: made(playing, ana),
            });
            expect(compose(state, 'ben')).toMatchObject({
                needs: [],
                source: made(playing, ben),
            });
        },
    );

    // Code added inside what is no longer there has no place.
    it.each(
        cases.filter(
            ({ ana, ben }) => ana.start <= ben.start || ben.end <= ana.start,
        ),
    )(
        "is only its own performer's when it comes later: $ana.text, $ben",
        ({ ana, ben, playing }) => {
            const by =
                ana.start >= ben.end
                    ? ben.text.length - (ben.end - ben.start)
                    : 0;
            const later = { ...ana, end: ana.end + by, start: ana.start + by };
            const state = written(playing, [ben, later], isTyped);
            const { needs, source } = compose(state, 'ana');
            expect(needs).toEqual([]);
            // Either side of code that is deleted is where it was put.
            expect(isWith(source ?? '', playing, ana.text), source ?? '').toBe(
                true,
            );
            expect(compose(state, 'ben')).toMatchObject({
                needs: [],
                source: made(playing, ben),
            });
        },
    );
});

it('what someone takes out of a comment is asked for without what else they changed', () => {
    const playing = "lead: $sine('e4')\n// bass: $saw('c2').lpf(800)\n";
    const [note, at] = [playing.indexOf('4'), playing.indexOf('// ')];
    const cutoff = playing.indexOf('800') - 3;
    const state = written(
        playing,
        [
            { author: 'ben', end: note + 1, start: note, text: '5' },
            { author: 'ben', end: at + 3, start: at, text: '' },
            { author: 'ana', end: cutoff + 3, start: cutoff, text: '900' },
        ],
        false,
    );
    expect(compose(state, 'ana').needs).toMatchObject([
        { author: 'ben', what: 'bass' },
    ]);
});

// Deleted a key at a time, each takes some of what the other did.
it('options that are deleted at once are none of the entry someone else deleted', () => {
    const playing = "x: $saw('c', { fm: 1, sync: 2 })\n";
    const gone = (text: string, code: string, author: string) => {
        const start = text.indexOf(code);
        return { author, end: start + code.length, start, text: '' };
    };
    const entry = gone(playing, ', sync: 2', 'ben');
    const options = gone(made(playing, entry), ', { fm: 1 }', 'ana');
    const state = written(playing, [entry, options], false);
    expect(compose(state, 'ana')).toMatchObject({
        needs: [],
        source: "x: $saw('c')\n",
    });
});
