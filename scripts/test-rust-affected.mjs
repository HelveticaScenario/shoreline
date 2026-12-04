#!/usr/bin/env node
// Runs `cargo test` only for workspace crates affected by the current diff,
// propagating changes upward through workspace dependency edges.
//
// Usage:
//   node scripts/test-rust-affected.mjs               # local: merge-base(HEAD, origin/master) + working tree
//   node scripts/test-rust-affected.mjs --base <sha>  # CI PR: diff against base SHA
//   node scripts/test-rust-affected.mjs --all         # full workspace test suite
//   node scripts/test-rust-affected.mjs --dry-run     # print affected crates without running tests

import { execFileSync, spawnSync } from 'node:child_process';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const forceAll = args.includes('--all');
const baseIdx = args.indexOf('--base');
let baseArg = null;
if (baseIdx !== -1) {
    const val = args[baseIdx + 1];
    if (!val || val.startsWith('-')) {
        console.error(
            '[test-rust-affected] --base requires a commit or ref argument.',
        );
        process.exit(2);
    }
    baseArg = val;
}

const FULL_SUITE_FILES = new Set([
    'Cargo.toml',
    'Cargo.lock',
    'rust-toolchain.toml',
    'scripts/test-rust-affected.mjs',
]);
const FULL_SUITE_PREFIXES = ['.cargo/'];

function runCapture(cmd, cmdArgs) {
    return execFileSync(cmd, cmdArgs, { cwd: ROOT, encoding: 'utf8' });
}

function runInherited(cmd, cmdArgs) {
    const res = spawnSync(cmd, cmdArgs, { cwd: ROOT, stdio: 'inherit' });
    if (res.status !== 0) process.exit(res.status ?? 1);
}

function loadWorkspace() {
    const meta = JSON.parse(
        runCapture('cargo', ['metadata', '--no-deps', '--format-version', '1']),
    );
    const memberIds = new Set(meta.workspace_members);
    const crates = new Map();
    const revDeps = new Map();

    for (const pkg of meta.packages) {
        if (!memberIds.has(pkg.id)) continue;
        const dir = relative(ROOT, dirname(pkg.manifest_path)).replaceAll(
            '\\',
            '/',
        );
        crates.set(pkg.name, dir);
        revDeps.set(pkg.name, new Set());
    }

    for (const pkg of meta.packages) {
        if (!memberIds.has(pkg.id)) continue;
        for (const dep of pkg.dependencies) {
            if (crates.has(dep.name)) {
                revDeps.get(dep.name).add(pkg.name);
            }
        }
    }

    return { crates, revDeps };
}

function resolveBase(ref) {
    try {
        return runCapture('git', ['merge-base', 'HEAD', ref]).trim();
    } catch {
        return ref;
    }
}

function getChangedFiles() {
    /** @type {Set<string>} */
    const files = new Set();
    if (baseArg) {
        const base = resolveBase(baseArg);
        for (const line of runCapture('git', [
            'diff',
            '--name-only',
            base,
            'HEAD',
        ]).split('\n')) {
            if (line.trim()) files.add(line.trim());
        }
        return [...files];
    }

    let baseRef = 'origin/master';
    try {
        runCapture('git', ['rev-parse', '--verify', baseRef]);
    } catch {
        baseRef = 'master';
    }
    const base = resolveBase(baseRef);
    for (const line of runCapture('git', ['diff', '--name-only', base]).split(
        '\n',
    )) {
        if (line.trim()) files.add(line.trim());
    }
    for (const line of runCapture('git', [
        'ls-files',
        '--others',
        '--exclude-standard',
    ]).split('\n')) {
        if (line.trim()) files.add(line.trim());
    }
    return [...files];
}

function sortNames(iter) {
    return [...iter].sort((a, b) => a.localeCompare(b));
}

function computeAffected({ crates, revDeps }) {
    if (forceAll)
        return { all: true, affected: sortNames(crates.keys()), reason: '' };

    const changed = getChangedFiles();
    const dirty = new Set();

    for (const file of changed) {
        if (
            FULL_SUITE_FILES.has(file) ||
            FULL_SUITE_PREFIXES.some((p) => file.startsWith(p))
        ) {
            return {
                all: true,
                affected: sortNames(crates.keys()),
                reason: file,
            };
        }
        if (file === 'crates/reserved_member_names.rs') {
            dirty.add('modular_derive');
            dirty.add('modular');
            continue;
        }
        if (
            file === 'scripts/gen-sp-fixture.mjs' ||
            file.startsWith('src/main/dsl/miniNotation/')
        ) {
            dirty.add('modular_pattern');
            continue;
        }
        for (const [name, dir] of crates) {
            if (file === dir || file.startsWith(`${dir}/`)) {
                dirty.add(name);
            }
        }
    }

    const queue = [...dirty];
    while (queue.length > 0) {
        const curr = queue.pop();
        for (const dep of revDeps.get(curr) ?? []) {
            if (!dirty.has(dep)) {
                dirty.add(dep);
                queue.push(dep);
            }
        }
    }

    return { all: false, affected: sortNames(dirty), reason: '' };
}

const workspace = loadWorkspace();
const { all, affected, reason } = computeAffected(workspace);

if (affected.length === 0) {
    console.log(
        '[test-rust-affected] No Rust crates affected — skipping cargo test.',
    );
    process.exit(0);
}

const modeLabel = all
    ? reason.length > 0
        ? `full suite (${String(reason)})`
        : 'full suite'
    : `${affected.length} affected crate(s)`;
console.log(
    `[test-rust-affected] Running ${modeLabel}: ${affected.join(', ')}`,
);

if (dryRun) process.exit(0);

if (affected.includes('modular_pattern')) {
    runInherited(process.execPath, [
        resolve(ROOT, 'scripts/gen-sp-fixture.mjs'),
    ]);
}

const libCrates = affected.filter((c) => c !== 'modular');
if (libCrates.length > 0) {
    runInherited('cargo', ['test', ...libCrates.flatMap((c) => ['-p', c])]);
}
if (affected.includes('modular')) {
    runInherited('cargo', ['test', '-p', 'modular', '--lib']);
}
