#!/usr/bin/env node
// Proves the rules of shared editing, and checks that the app's kernel
// (changes.ts, reorder.ts and scans.ts in src/main/session/changes) does what
// the proved one does.
//
// Usage:
//   node scripts/prove/prove.mjs [--seconds <n>] [--seed <n>]
//
// Needs Dafny 4.11 on the PATH, or at $DAFNY, and Z3 where Dafny finds it, or
// at $Z3: https://github.com/dafny-lang/dafny/wiki/INSTALL

import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { compareKernels } from './compareKernels.mjs';

const ROOT = path.resolve(import.meta.dirname, '../..');
const PROOF = path.join(ROOT, 'src/main/session/changes/proof');
const FILES = [
    'texts',
    'edits',
    'controlEdits',
    'commits',
    'rebases',
    'rediffs',
    'marks',
    'gaps',
    'scans',
    'stretches',
    'giveBacks',
    'reorders',
    'movedEdits',
    'session',
].map((name) => path.join(PROOF, `${name}.dfy`));
// A `char` is what one is in JavaScript, half of a surrogate pair included.
const LANGUAGE = ['--unicode-char:false', '--allow-deprecation'];

const { values } = parseArgs({
    options: {
        seconds: { default: '20', type: 'string' },
        seed: { default: String(Date.now() % 1e9), type: 'string' },
    },
});

function dafny(command, ...args) {
    const { error, status, stdout } = spawnSync(
        process.env.DAFNY ?? 'dafny',
        [command, ...args, ...LANGUAGE],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] },
    );
    if (error) {
        throw new Error(`Dafny does not run: ${error.message}`);
    }
    return { isDone: status === 0, output: stdout.trim() };
}

function check(what, { isDone, output }) {
    console.log(`${isDone ? 'ok    ' : 'FAILED'} ${what}\n${output}\n`);
    if (!isDone) {
        process.exit(1);
    }
}

const solver = process.env.Z3 ? ['--solver-path', process.env.Z3] : [];
check(
    'every rule is proved',
    dafny(
        'verify',
        ...FILES,
        ...solver,
        '--cores=75%',
        '--verification-time-limit=60',
    ),
);
const audit = dafny('audit', FILES.at(-1));
check('nothing is assumed', {
    isDone: audit.isDone && /\b0 findings\b/.test(audit.output),
    output: audit.output,
});

const folder = mkdtempSync(path.join(tmpdir(), 'shoreline-proof-'));
try {
    const out = path.join(folder, 'model');
    const translated = dafny(
        'translate',
        'js',
        FILES.at(-1),
        '--no-verify',
        '--include-runtime',
        `--output=${out}`,
    );
    if (!translated.isDone) {
        check('the proved kernel is translated', translated);
    }
    check(
        'the app does what is proved',
        await compareKernels(
            readFileSync(`${out}.js`, 'utf8'),
            path.dirname(PROOF),
            { seconds: Number(values.seconds), seed: Number(values.seed) },
        ),
    );
} finally {
    rmSync(folder, { force: true, recursive: true });
}
