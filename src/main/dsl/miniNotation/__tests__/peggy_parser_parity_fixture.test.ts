/**
 * Checks the Peggy↔Rust parser parity fixture consumed by the Rust
 * integration test `crates/modular_pattern/tests/peggy_parser_parity.rs`.
 *
 * For every input case the fixture holds the production Peggy TS parser's
 * AST as JSON. The Rust descent test_parser parses the same input and
 * compares its serde AST against it, after zeroing RandomChoice / Degrade
 * seeds (both parsers assign them depth-first, but not in the same order
 * for every nested construct, and the seed value is incidental to shape).
 *
 * The test fails when the Peggy parser's output differs from the committed
 * fixture. After a grammar change, rewrite the fixture with
 * `UPDATE_FIXTURES=1 pnpm gen:parser-parity-fixture`.
 */

import { expect, test } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseMini } from '../parser';

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURE_PATH = resolve(
    __dirname,
    '..',
    '..',
    '..',
    '..',
    '..',
    'crates',
    'modular_pattern',
    'src',
    '__fixtures__',
    'peggy_parser_parity.json',
);

// Grammar surface covered by the Rust descent test_parser. The TS Peggy
// parser supports a strict superset (e.g. `-` as Rest, polymeter `{...}`,
// `$()`-only sigils) — fixture rows are restricted to the intersection
// so the Rust side can actually parse each input.
//
// Mirrors GRAMMAR_CASES in `sp.test.ts`, minus:
//   - "rest dash" (`-`)  — test_parser.rs treats `-` only as a number prefix.
const PARITY_CASES: Array<{ label: string; input: string }> = [
    { label: 'pure number', input: '0' },
    { label: 'pure negative number', input: '-3' },
    { label: 'altered number sharp', input: '2+' },
    { label: 'altered number double flat', input: '4--' },
    { label: 'altered negative number', input: '-1+++' },
    { label: 'altered numbers in a sequence', input: '0 2- [4+ 6]*2' },
    { label: 'altered decimal', input: '0.5+' },
    { label: 'marks then modifier', input: '2+*2' },
    { label: 'marks then rest', input: '2-~' },
    { label: 'mark before a number is a negative number', input: '2-3' },
    { label: 'mark before a decimal is a negative number', input: '2-.5' },
    { label: 'pure Hz', input: '440hz' },
    { label: 'note with octave', input: 'c4' },
    { label: 'note bare letter (octave null)', input: 'c' },
    { label: 'note sharp', input: 'c#4' },
    { label: 'note flat', input: 'eb3' },
    { label: 'note flat no octave', input: 'eb' },
    { label: 'note b-flat no octave', input: 'bb' },
    { label: 'note f-alias flat no octave', input: 'cf' },
    { label: 'note s-alias sharp', input: 'cs4' },
    { label: 'rest tilde', input: '~' },
    { label: 'sequence (null weights)', input: '0 1 2' },
    { label: 'fast subsequence []', input: '[0 1] 2' },
    { label: 'slow subsequence <>', input: '<0 1 2>' },
    {
        label: 'stack inside slow subsequence <a b, c d e>',
        input: '<0 1, 2 3 4>',
    },
    { label: 'stack via comma', input: '0,1,2' },
    { label: 'nested stack inside []', input: '[0 1, 2 3]' },
    { label: 'fast modifier *n', input: '0*2' },
    { label: 'slow modifier /n', input: '0/2' },
    { label: 'replicate !n', input: '0!3' },
    { label: 'replicate ! default', input: '0!' },
    { label: 'replicate ! then whitespace-separated event', input: '1! 2' },
    { label: 'degrade ? with prob', input: '0?0.5' },
    { label: 'degrade ? adjacent integer prob', input: '1?2' },
    { label: 'degrade ? default prob (null)', input: '0?' },
    { label: 'degrade ? then whitespace-separated event', input: '1? 2' },
    { label: 'leading-dot decimal', input: '.5' },
    { label: 'negative leading-dot decimal', input: '-.5' },
    { label: 'euclidean (k,n) no rotation', input: '0(3,8)' },
    { label: 'euclidean with rotation', input: '0(3,8,1)' },
    { label: 'chord on a note', input: 'c3:M7' },
    { label: 'chord with accidental, inversion, just', input: 'eb:m7^1%' },
    { label: 'chord then euclidean', input: 'c:m(3,8)' },
    { label: 'chord beside notes', input: 'c2 g:7b9b13sus*2 e' },
    { label: 'scale on a note', input: 'd3(dorian)' },
    { label: 'scale of intervals then euclidean', input: 'c(0 3 7)(3,8)' },
    { label: 'note euclidean beside a scale', input: 'c(3,8) a(just)' },
    { label: 'fast factor as subsequence', input: 'c*[1 2]' },
    { label: 'slow factor as fast subsequence', input: '0/[2 3]' },
    { label: 'fast factor as slow subsequence', input: '0*<2 3>' },
    { label: 'slow factor as slow subsequence', input: '0/<2 3>' },
    { label: 'weight @n positional', input: '0@2 1' },
    { label: 'random choice |', input: '0|1|2' },
    { label: 'rest inside choice', input: '0|~|2' },
    { label: 'choice of space-separated sequences', input: '0 1 | 2 3' },
    { label: 'choice of fast subsequences', input: '[0 1] | [2 3]' },
    {
        label: 'choice of comma-chord subsequences',
        input: '[0,0,0] | [0,-7,0]',
    },
    { label: 'replicate !! accumulates to 3', input: '0!!' },
    { label: 'weight bare @ defaults to 2', input: '0@' },
    { label: 'truthy atom x', input: 'x' },
    { label: 'truthy atom uppercase X', input: 'X' },
    { label: 'boolean structure sequence', input: 'x ~ x x' },
    { label: 'truthy with euclidean', input: 'x(3,8)' },
    { label: 'truthy in slow subsequence', input: '<x ~>' },
    { label: 'truthy with fast modifier', input: 'x*2' },
    { label: 'velocity on a note', input: "c3'4 e3" },
    { label: 'velocity on a chord', input: "c3:M7'3" },
    { label: 'velocity on a number', input: "2'1.85" },
    { label: 'velocity then fast', input: "c'4*2" },
    { label: 'velocity then degrade', input: "x'2.5?" },
    { label: 'velocity then euclidean', input: "c'4(3,8)" },
    { label: 'velocity inside a group', input: "[c'4.5 e]" },
    { label: 'velocity on a fast group', input: "[c e]'2.5" },
    { label: 'velocity on a slow group, then fast', input: "<c e>'2.5*2" },
    { label: 'marked atom in a marked group', input: "[c'4.5 e]'2.5" },
    { label: 'velocity on a stacked group', input: "[c,e,g]'3" },
    { label: 'decimal velocity', input: "c'3.125" },
];

/**
 * Walk a MiniAST JSON value and zero every RandomChoice / Degrade seed.
 * Seeds are assigned depth-first on both sides but the depth-first
 * walk order can differ for nested constructs (the Peggy action fires
 * top-down, the descent parser increments bottom-up). The seed itself
 * is determinism metadata for downstream `Pattern` construction — its
 * exact numeric value is not part of the syntactic shape.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function normalizeSeeds(node: any): any {
    if (Array.isArray(node)) {
        return node.map(normalizeSeeds);
    }
    if (node === null || typeof node !== 'object') {
        return node;
    }
    if ('RandomChoice' in node) {
        // Shape: { RandomChoice: [children[], seed] }
        const [children] = node.RandomChoice;
        return { RandomChoice: [normalizeSeeds(children), 0] };
    }
    if ('Degrade' in node) {
        // Shape: { Degrade: [child, prob|null, seed] }
        const [child, prob] = node.Degrade;
        return { Degrade: [normalizeSeeds(child), prob, 0] };
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node)) {
        out[k] = normalizeSeeds(v);
    }
    return out;
}

test('the committed parity fixture matches the Peggy parser', () => {
    const rows = PARITY_CASES.map(({ label, input }) => ({
        label,
        input,
        peggy_ast: normalizeSeeds(parseMini(input)),
    }));
    if (process.env.UPDATE_FIXTURES) {
        writeFileSync(FIXTURE_PATH, JSON.stringify(rows, null, 2));
    }
    expect(
        JSON.parse(readFileSync(FIXTURE_PATH, 'utf8')),
        'run `UPDATE_FIXTURES=1 pnpm gen:parser-parity-fixture`',
    ).toEqual(rows);
});
