import { expect, test } from 'vitest';
import { parseShoreline } from '@shoreline/lang';
import { cpuTimeOf } from './cpuTime';

const parse = (source: string) => parseShoreline(source, { cache: false });

test.each([
    'x ? a : T := ',
    'x ? a : T := f(',
    'x ? a ? b : c := 1 : ',
    'x ? (a): T => ',
    'x ? async (a): T => ',
])('40 of %s inside each other are read in time', (text) => {
    const ms = cpuTimeOf(() => {
        expect(parse(`y = ${text.repeat(40)}(`).recovered).toBe(true);
    });
    expect(ms).toBeLessThan(3000);
});

const LINES = Array.from(
    { length: 300 },
    (_, i) => `t${i}: $saw(s${i} := $\`c e\`).amp($perc(s${i}))`,
);

test.each([
    ['first', `kick: $saw(\n${LINES.join('\n')}`, 301],
    ['last', `${LINES.join('\n')}\nkick: $saw(`, 301],
    [
        'every tenth',
        LINES.map((line, i) => (i % 10 ? line : `t${i}: $saw(`)).join('\n'),
        300,
    ],
    ['an open template first', `kick: $cycle(\`\n${LINES.join('\n')}`, 301],
])(
    'a patch of 300 tracks with a broken statement recovers in time for a keystroke: %s',
    (_where, source, statements) => {
        const ms = cpuTimeOf(() => {
            expect(parse(source).program.body).toHaveLength(statements);
        });
        expect(ms).toBeLessThan(1000);
    },
);
