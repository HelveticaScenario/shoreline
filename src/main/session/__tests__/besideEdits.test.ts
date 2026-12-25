import type { ModuleSchema } from '@modular/core';
import { describe, expect, it } from 'vitest';
import schemasJson from '../../../../crates/modular/schemas.json';
import type { TextEdit } from '../changes/changes';
import { Timeline } from '../changes/moments';
import { compose } from '../changes/needs';
import { cachedFacetParamResolver } from '../facetParamResolver';

const paramResolver = cachedFacetParamResolver(
    () => schemasJson as unknown as ModuleSchema[],
);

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

interface Edit extends TextEdit {
    readonly author: string;
}

const made = (text: string, { end, start, text: added }: TextEdit) =>
    text.slice(0, start) + added + text.slice(end);

/** What two edits leave, each where it is in the text by then. */
function written(playing: string, edits: readonly Edit[], isTyped: boolean) {
    const buffer = new Timeline(
        { changes: [], playing, taken: [] },
        paramResolver,
    );
    for (const { author, end, start, text } of edits) {
        const pieces = isTyped && text ? text.split('') : [text];
        for (const [i, piece] of pieces.entries()) {
            buffer.write({
                author,
                end: i === 0 ? end : start + i,
                kind: 'typing',
                start: start + i,
                text: piece,
            });
        }
    }
    return buffer.state;
}

const cases = Object.values(BUFFERS).flatMap(({ adds, playing, replaces }) =>
    adds.flatMap(([before, added]) =>
        replaces.map(([code, text]) => {
            const at = before ? playing.indexOf(before) : playing.length;
            const ana = { author: 'ana', end: at, start: at, text: added };
            const benIn = (seen: string): Edit => {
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
