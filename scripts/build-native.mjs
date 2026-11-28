#!/usr/bin/env node
// Builds the native addon in crates/modular, then writes schemas.json and
// referenceCategories.json from it.
//
// usage: build-native.mjs <release|dev|test|debug> [--features=...]
//
//   release  shipping build: fat LTO (cargo profile `release`)
//   dev      `yarn start`: release opts without cross-crate LTO, incremental
//            (profile `dev-opt`)
//   test     bindings for vitest, e2e and type generation (profile `quick`)
//   debug    unoptimised, for a native debugger (profile `dev`)
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CRATE_DIR = join(ROOT, 'crates', 'modular');

const MODES = {
    release: { napi: ['--release'], dir: 'release' },
    dev: { napi: ['--profile', 'dev-opt'], dir: 'dev-opt' },
    test: { napi: ['--profile', 'quick'], dir: 'quick' },
    debug: { napi: [], dir: 'debug' },
};

const [modeName, ...rest] = process.argv.slice(2);
const mode = MODES[modeName];
if (!mode) {
    console.error(
        `usage: build-native.mjs <${Object.keys(MODES).join('|')}> [--features=...]`,
    );
    process.exit(2);
}
const features = rest.filter((arg) => arg.startsWith('--features'));

function run(args, cwd = CRATE_DIR) {
    const result = spawnSync(args[0], args.slice(1), { stdio: 'inherit', cwd });
    if (result.status !== 0) process.exit(result.status ?? 1);
}

run([
    process.execPath,
    join(ROOT, 'scripts', 'napi-build.mjs'),
    '--platform',
    '--esm',
    ...mode.napi,
    ...features,
]);
run([
    process.execPath,
    join(ROOT, 'scripts', 'copy-debuginfo.mjs'),
    `--profile-dir=${mode.dir}`,
]);
const addon = await import(pathToFileURL(join(CRATE_DIR, 'index.js')).href);
writeFileSync(join(CRATE_DIR, 'schemas.json'), addon.schemasJson());
writeFileSync(
    join(CRATE_DIR, 'referenceCategories.json'),
    addon.referenceCategoriesJson(),
);
