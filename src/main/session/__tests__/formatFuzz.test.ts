import { parseShoreline, sameProgram } from '@shoreline/lang';
import * as fc from 'fast-check';
import { afterAll, describe, expect, it } from 'vitest';
import { formatShorelineText } from '../../../lsp/formatting';
import { resolvePrettierOptions } from '../../../shared/dsl/prettierOptions';
import { textOf, updateOf } from '../changes/changes';
import type { Tracked } from '../changes/items';
import { type Moment, Timeline } from '../changes/moments';
import { compose } from '../changes/needs';
import { keysOf, paramResolver } from './writtenEdits';

const PEERS = ['ana', 'ben', 'cy'] as const;
const PATCHES = [
    [
        "a: $saw('c2',{sync:2,fm:1}).lpf(800,1).scope()",
        '',
        '',
        'b: $mix([$sine(\'e4\'),$pulse("g3")]).hpf(200).track({gain:4})',
        "c:$pulse('g3')",
        'd: $noise().amp($adsr($clock.beat,{attack:1,decay:2})).lpf(500).hpf(20).track({ gain: 3 })',
        '',
    ].join('\n'),
    [
        'const level = 3',
        "a: $saw('c2')",
        '    .lpf(800)',
        '    .amp(level)',
        "b: $sine('e4').track({",
        '    gain: 2,',
        '    pan: 1,',
        '})',
    ].join('\n'),
];

const NUM_RUNS = Number(process.env.SHORELINE_FUZZ_RUNS ?? 60);
const SEED_ENV = process.env.SHORELINE_FUZZ_SEED ?? '20261226';
const PATH = process.env.SHORELINE_FUZZ_PATH;

const pick = fc.nat({ max: 30 });
const anyEdit = fc.record({
    isTyped: fc.boolean(),
    kind: fc.constantFrom(
        'add entry',
        'add line',
        'add module',
        'add option',
        'add options',
        'control',
        'control',
        'delete line',
        'delete module',
        'format',
        'format',
        'format',
        'ask',
        'land',
        'value',
        'value' as const,
    ),
    peer: fc.constantFrom(...PEERS),
    pick,
});
type Edit = typeof anyEdit extends fc.Arbitrary<infer T> ? T : never;

/** Each edit, by what it goes in place of or after, and what it writes. */
const EDITS: Record<
    Exclude<Edit['kind'], 'ask' | 'control' | 'format' | 'land'>,
    readonly [RegExp, (n: number) => string]
> = {
    'add entry': [/(?<=\[[^\]]*)(?=\])/g, (n) => `,$sine(${n})`],
    'add line': [/(?<=^|\n)(?=[a-z]+\d*:)/g, (n) => `z${n}:$tri({a:${n}})\n`],
    'add module': [/(?<=\))(?=\n|$|\.)/g, (n) => `.amp( ${n})`],
    'add option': [/(?<=\d)(?=,?\s*\})/g, (n) => `,q${n}:${n}`],
    'add options': [/(?<=\$[a-z]+\('[^']*')(?=\))/g, (n) => `,{fm:${n}}`],
    'delete line': [/(?<=^|\n)[a-z]+\d*:.*\n?/g, () => ''],
    'delete module': [/\.[a-z]+\([^()]*\)/g, () => ''],
    value: [/'[^']*'|(?<![\w$])\d+(?=[,)}\s])/g, (n) => String(n)],
};

/** The value of the first gain, which a control moves. */
const GAIN = /(?<=gain:\s*)\d+/;

const isSame = (one: string, other: string) =>
    sameProgram(parseShoreline(one), parseShoreline(other));

/** The updates after a format, and how many ask first that did not before it. */
const seen = { asking: 0, updates: 0 };

const wordsOf = (text: string) => text.match(/\w+/g) ?? [];

function check(before: Tracked, after: Tracked): void {
    expect(isSame(before.playing, after.playing), 'what plays').toBe(true);
    for (const peer of PEERS) {
        const [was, is] = [before, after].map((state) => {
            const { needs, source } = compose(state, peer);
            return {
                holds: state.changes
                    .filter(({ owner }) => owner === peer)
                    .flatMap(({ text }) => wordsOf(text)),
                needs: needs.map(({ author }) => author),
                own: updateOf(state, ({ owner }) => owner === peer),
                source,
            };
        });
        const about = `${peer}'s update\n${was.own}\n---\n${is.own}`;
        expect(is.holds, about).toEqual(was.holds);
        seen.updates++;
        if (was.needs.length === 0 && is.needs.length > 0) {
            seen.asking++;
            continue;
        }
        expect(is.needs, about).toEqual(was.needs);
        if (was.source === null || is.source === null) {
            expect(is.source, about).toBe(was.source);
        } else {
            expect(isSame(was.source, is.source), about).toBe(true);
        }
    }
}

async function play(patch: string, edits: readonly Edit[], trace: string[]) {
    const timeline = new Timeline(
        { changes: [], playing: patch, taken: [] },
        paramResolver,
    );
    let values = 101;
    const asked: { moment: Moment; peer: string; source: string }[] = [];
    for (const { isTyped, kind, peer, pick: n } of edits) {
        const { state } = timeline;
        const live = textOf(state);
        if (kind === 'ask') {
            const { needs, source } = compose(state, peer);
            if (source !== null && needs.length === 0) {
                asked.push({ moment: timeline.mark(), peer, source });
                trace.push(`${peer} asks`);
            }
        } else if (kind === 'land') {
            const run = asked.shift();
            if (run) {
                trace.push(`${run.peer}'s update lands`);
                timeline.land(run.moment, run.peer, false, run.source);
                expect(textOf(timeline.state)).toBe(live);
                const { playing } = timeline.state;
                expect(
                    isSame(playing, run.source),
                    `${playing}\n---\n${run.source}`,
                ).toBe(true);
                timeline.playingIs(playing);
            }
        } else if (kind === 'control') {
            const value = String(values++);
            const isWritten = n % 2 === 0;
            trace.push(
                `${peer} turns the gain to ${value}${isWritten ? '' : ', unwritten'}`,
            );
            for (const run of asked) {
                run.source = run.source.replace(GAIN, value);
            }
            timeline.playingIs(state.playing.replace(GAIN, value));
            const found = GAIN.exec(live);
            if (found && isWritten) {
                const start = found.index;
                const end = start + found[0].length;
                timeline.write({
                    author: peer,
                    end,
                    kind: 'control',
                    start,
                    text: value,
                });
            }
        } else if (kind === 'format') {
            if (parseShoreline(live).recovered) {
                continue;
            }
            const text = await formatShorelineText(
                live,
                resolvePrettierOptions(),
            );
            trace.push(`${peer} formats\n${live}\n=>\n${text}`);
            const format = {
                author: peer,
                end: live.length,
                kind: 'format',
                start: 0,
                text,
            } as const;
            timeline.write(format);
            expect(textOf(timeline.state)).toBe(text);
            check(state, timeline.state);
        } else {
            const [pattern, write] = EDITS[kind];
            const all = [...live.matchAll(pattern)];
            const found = all.at(n % Math.max(all.length, 1));
            if (found) {
                const text = write(values++);
                const start = found.index;
                const end = start + found[0].length;
                trace.push(
                    `${peer} ${kind}: ${JSON.stringify(live.slice(start - 12, end + 12))} [${JSON.stringify(found[0])} => ${JSON.stringify(text)}]`,
                );
                for (const key of keysOf({ end, start, text }, isTyped)) {
                    timeline.write({ ...key, author: peer, kind: 'typing' });
                }
            }
        }
    }
}

describe('formatting', () => {
    // Without a line break that the edits of two performers share, one of them
    // needs the other's.
    afterAll(() => {
        expect(seen.asking).toBeLessThanOrEqual(seen.updates * 0.01);
    });

    it.each(PATCHES)(
        'changes nobody’s edits in %#',
        async (patch) => {
            await fc.assert(
                fc.asyncProperty(
                    fc.array(anyEdit, { maxLength: 10, minLength: 2 }),
                    async (edits) => {
                        const trace: string[] = [];
                        try {
                            await play(patch, edits, trace);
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
});
