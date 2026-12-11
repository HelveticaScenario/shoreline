// Writes crates/modular_pattern/src/__fixtures__/sp_combine_strudel.json, the
// strudel ground truth that `sp_combine_strudel_parity.rs` checks `combine_sp`
// against: the first-cycle haps of `lhs._op<Mode>(rhs, add | sub)` for every
// alignment mode with each grammar construct on the left, and two-step chains
// like `$(...).scale(...).trans(rhs1).trans(rhs2)`.
//
// Run from the repo root after a strudel upgrade:
//   pnpm gen:sp-fixtures
//
// @strudel/mini is pinned at 1.2.5, which pins @strudel/core to match: 1.2.6
// depends on an @kabelsalat/web whose `dist/index.mjs` lacks the `SalatRepl`
// export that strudel's repl.mjs imports.

import * as mini from '@strudel/mini';
import { writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const FIXTURE = resolve(
    dirname(fileURLToPath(import.meta.url)),
    '..',
    'crates',
    'modular_pattern',
    'src',
    '__fixtures__',
    'sp_combine_strudel.json',
);

/** One of each grammar construct. */
const SOURCES = [
    '0',
    '0 1',
    '0 1 2',
    '[0 1] 2',
    '0,1',
    '<0 1 2>',
    '0*2',
    '0/2',
    '0!3',
    '0!!',
    '0(3,8)',
];

/** Distinct shapes for two-step chains: an atom, a sequence, a time
 *  modifier and one with gaps. */
const CHAIN_SOURCES = ['0', '0 1', '0*2', '0(3,8)'];

const OPS = { add: (a) => (b) => a + b, sub: (a) => (b) => a - b };

const MODES = {
    in: '_opIn',
    out: '_opOut',
    mix: '_opMix',
    squeeze: '_opSqueeze',
    squeezeout: '_opSqueezeOut',
    reset: '_opReset',
    restart: '_opRestart',
};
const MODE_NAMES = Object.keys(MODES);

const frac = (f) => {
    const n = Number(f.s * f.n);
    const d = Number(f.d);
    return d === 1 ? `${n}` : `${n}/${d}`;
};
const span = ({ begin, end }) => `${frac(begin)}..${frac(end)}`;

/** The first cycle of `lhs` after each `[op, mode, rhs]` step, as text. */
function haps(lhs, steps) {
    let pattern = mini.mini(lhs);
    for (const [op, mode, rhs] of steps) {
        pattern = pattern[MODES[mode]](mini.mini(rhs), OPS[op]);
    }
    return pattern.queryArc(0, 1).map((hap) => {
        if (hap.value === undefined || hap.value === null) {
            throw new Error(`a rest in ${lhs}: strudel queries leave them out`);
        }
        const whole = hap.whole ? ` of ${span(hap.whole)}` : '';
        return `${span(hap.part)}${whole} = ${hap.value}`;
    });
}

const rows = [];
const row = (lhs, steps) => rows.push({ lhs, steps, haps: haps(lhs, steps) });

// Each construct on the left once per op and mode, against a construct that
// rotates with the mode so every pair of shapes meets.
for (const op of Object.keys(OPS)) {
    MODE_NAMES.forEach((mode, m) => {
        SOURCES.forEach((lhs, i) => {
            const rhs = SOURCES[(i + 1 + m) % SOURCES.length];
            row(lhs, [[op, mode, rhs]]);
        });
    });
}

// Each mode first in a chain of add then sub, and of sub then add.
MODE_NAMES.forEach((mode1, k) => {
    for (const [op1, op2, shift2, rhs2At] of [
        ['add', 'sub', 3, 2],
        ['sub', 'add', 5, 3],
    ]) {
        const n = CHAIN_SOURCES.length;
        const mode2 = MODE_NAMES[(k + shift2) % MODE_NAMES.length];
        row(CHAIN_SOURCES[k % n], [
            [op1, mode1, CHAIN_SOURCES[(k + 1) % n]],
            [op2, mode2, CHAIN_SOURCES[(k + rhs2At) % n]],
        ]);
    }
});

await writeFile(FIXTURE, `${JSON.stringify(rows)}\n`);
console.log(`wrote ${rows.length} rows to ${FIXTURE}`);
