import type { ModuleSchema } from '@modular/core';
import { createFacetParamResolver } from '@shoreline/lang';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import schemasJson from '../../../../crates/modular/schemas.json';
import type { EditKind } from '../../../shared/sessionTypes';
import { apart, textOf, updateOf } from '../changes/changes';
import { Timeline } from '../changes/moments';
import { compose } from '../changes/needs';

const resolver = createFacetParamResolver(
    schemasJson as unknown as ModuleSchema[],
);
const PATCH = [
    'const root = $note(1)',
    "bass: $saw('c2').lpf(800, { resonance: 2 })",
    "lead: $sine('e4') // hi",
    'pad: $cycle(`c4 e4`) /* soft */',
    '$out($saw(2))',
    '$setTempo(120)',
].join('\n');

/** The patch playing, with edits to it by several performers. */
class Shared {
    readonly timeline = new Timeline(
        { changes: [], playing: PATCH, taken: [] },
        () => resolver,
    );

    get text(): string {
        return textOf(this.timeline.state);
    }

    type(
        author: string,
        start: number,
        end: number,
        text: string,
        kind: EditKind = 'typing',
    ): void {
        this.timeline.write({ author, end, kind, start, text });
    }

    replace(author: string, search: string, text: string): void {
        const at = this.text.indexOf(search);
        expect(at, `"${search}" in ${this.text}`).toBeGreaterThanOrEqual(0);
        this.type(author, at, at + search.length, text);
    }

    /** What an update by `author` plays, or null if it is refused. */
    playedBy(author: string): string | null {
        return compose(this.timeline.state, author, false).source;
    }
}

describe('an update beside code that cannot be read', () => {
    it.each([
        [',', '$out('],
        ['`', '$out('],
        ['(', '$out('],
        ['*/', '$out('],
        ['/*', 'lead:'],
        ['.', 'lead:'],
        [' +', '\nlead:'],
        ['.', '\npad:'],
        ['`', '\npad:'],
        ['${', "'e4'"],
        ['}', 'const root'],
        ["'", '$setTempo'],
    ])('plays all of its edits, with %j typed before %j', (key, place) => {
        const shared = new Shared();
        shared.replace('ben', 'c4 e4', 'd4 e4');
        const at = shared.text.indexOf(place);
        shared.type('ana', at, at, key);
        expect(shared.playedBy('ben')).toBe(PATCH.replace('c4 e4', 'd4 e4'));
    });

    it('is not held back by a name someone else declares that is built in', () => {
        const shared = new Shared();
        shared.replace('ana', 'const root', 'const $noise = 1\nconst root');
        shared.replace('ben', '$saw(2)', "$noise('pink')");
        expect(shared.playedBy('ben')).toBe(
            PATCH.replace('$saw(2)', "$noise('pink')"),
        );
    });

    it('is refused for unfinished code of its own alone', () => {
        const shared = new Shared();
        shared.replace('ana', "'e4')", "'e4'");
        shared.replace('ben', '800', '900');
        expect(shared.playedBy('ana')).toBeNull();
        expect(shared.playedBy('ben')).toBe(PATCH.replace('800', '900'));
    });
});

const KEYS = '()[]{}\'"`,.:;=+-*/?_ $x1\n'.split('');
const WORDS = [
    '/*',
    '*/',
    '//',
    '${',
    'const ',
    '\nhat: $noise(',
    ").lpf('",
    '\n\n',
    '=> {',
    "bass: $saw('c2')",
];
const edits = fc.array(
    fc.record({
        at: fc.nat(),
        author: fc.constantFrom('ana', 'cat'),
        kind: fc.constantFrom<EditKind[]>('typing', 'undo'),
        size: fc.constantFrom(0, 0, 0, 1, 1, 6, 30),
        text: fc.oneof(
            fc.constantFrom(...KEYS),
            fc.constantFrom(...WORDS),
            fc.constant(''),
        ),
    }),
    { maxLength: 25, size: 'max' },
);
const MINE = [
    ['800', '900'],
    ["'e4'", "'g4'"],
    ['c4 e4', 'd4'],
    ['$saw(2)', '$saw(3).amp(2)'],
    ['120', '90'],
    ['const root = $note(1)\n', ''],
    ['$setTempo', "hat: $noise('pink')\n$setTempo"],
] as const;

describe('whatever others type', () => {
    it('leaves an update as it was, unless it is in or beside its edits', async () => {
        await fc.assert(
            fc.property(
                fc.subarray([...MINE], { minLength: 1 }),
                edits,
                (mine, typed) => {
                    const shared = new Shared();
                    for (const [search, text] of mine) {
                        shared.replace('ben', search, text);
                    }
                    const update = shared.playedBy('ben');
                    expect(update).not.toBeNull();
                    for (const { at, author, kind, size, text } of typed) {
                        const { state } = shared.timeline;
                        const was = shared.text;
                        const start = at % (was.length + 1);
                        const end = Math.min(start + size, was.length);
                        const isMine = ({ owner }: { owner: string }) =>
                            owner === 'ben';
                        const isClear =
                            apart(state, { end, start, text }).filter(isMine)
                                .length === state.changes.filter(isMine).length;
                        if (!isClear) {
                            continue;
                        }
                        shared.type(author, start, end, text, kind);
                        expect(shared.text).toBe(
                            was.slice(0, start) + text + was.slice(end),
                        );
                        expect(updateOf(shared.timeline.state, isMine)).toBe(
                            update,
                        );
                        expect(shared.playedBy('ben')).toBe(update);
                    }
                },
            ),
            {
                numRuns: Number(process.env.SHORELINE_FUZZ_RUNS ?? 150),
                seed: Number(process.env.SHORELINE_FUZZ_SEED ?? 20261225),
            },
        );
    }, 120_000);
});
