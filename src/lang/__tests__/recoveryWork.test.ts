import { expect, test } from 'vitest';
import { parseShoreline } from '@shoreline/lang';
import { tokensRead } from './tokensRead';

const parse = (source: string) => parseShoreline(source, { cache: false });

test.each([
    'x ? a : T := ',
    'x ? a : T := f(',
    'x ? a ? b : c := 1 : ',
    'x ? (a): T => ',
    'x ? async (a): T => ',
])('nesting %s deeply reads a bounded amount', async (text) => {
    const nested = (depth: number) => `y = ${text.repeat(depth)}(`;
    const shallow = await tokensRead(() => parse(nested(20)));
    const deep = await tokensRead(() => {
        expect(parse(nested(40)).recovered).toBe(true);
    });
    expect(deep).toBeLessThanOrEqual(2 * shallow);
    // Failed attempts stop being reread past a fixed amount of text, however
    // deep the nesting.
    expect(deep).toBeLessThan(400_000);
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
    [
        'one of many lines first',
        `kick: $saw(\n${'- 1\n'.repeat(300)}${LINES.join('\n')}`,
        301,
    ],
])(
    'a patch of 300 tracks with a broken statement is read about once: %s',
    async (_where, source, statements) => {
        const whole = await tokensRead(() => parse(LINES.join('\n')));
        const broken = await tokensRead(() => {
            expect(parse(source).program.body).toHaveLength(statements);
        });
        expect(broken).toBeLessThan(2 * whole);
    },
);
