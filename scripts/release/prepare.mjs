#!/usr/bin/env node

/**
 * Turns the pending changie fragments into the next release: writes
 * `.changes/vX.Y.Z.md`, regenerates CHANGELOG.md and sets package.json's
 * version. The Release PR workflow runs this on a fresh branch off master;
 * merging that PR is what ships the release (see .github/workflows/release.yml).
 *
 * The version comes from the fragments' kinds (`changie next auto`) unless
 * `.changes/release-as` names one explicitly; that file is consumed here.
 *
 * Prints nothing and changes nothing when there are no pending fragments.
 * Otherwise writes `version=X.Y.Z` to $GITHUB_OUTPUT (or stdout).
 *
 * `--canary` prepares a canary build of the checked-out commit, whose changes
 * are never committed: the version is the next release's with a
 * `-canary<seconds>` suffix from the commit's Unix time, and a commit with
 * no pending fragments counts as the next patch. The version never falls below
 * a published canary's, which installed canaries would ignore as older even
 * when removing a pending entry lowers the next release's. Squirrel.Windows allows the
 * suffix no dots and at most 20 characters, and compares the number at its end
 * as a signed 32-bit integer, which Unix time fits until January 2038. package.json's name and
 * productName also gain a canary suffix; every platform derives the installed
 * app's identity from them, so the canary installs beside the release.
 */

import { execFileSync } from 'node:child_process';
import {
    appendFileSync,
    existsSync,
    readdirSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const CHANGES = join(ROOT, '.changes');
const RELEASE_AS = join(CHANGES, 'release-as');
const PACKAGE_JSON = join(ROOT, 'package.json');

const changie = (...args) =>
    execFileSync(join(ROOT, 'node_modules', '.bin', 'changie'), args, {
        cwd: ROOT,
        encoding: 'utf8',
    }).trim();

const canary = process.argv.includes('--canary');

function canarySuffix() {
    const seconds = execFileSync('git', ['show', '-s', '--format=%ct'], {
        cwd: ROOT,
        encoding: 'utf8',
    }).trim();
    if (Number(seconds) > 0x7fffffff) {
        throw new Error(`Squirrel.Windows cannot compare canary${seconds}`);
    }
    return `-canary${seconds}`;
}

/** Every published canary has a tag; drafts have none. */
function publishedCanaryReleases() {
    return execFileSync(
        'git',
        ['ls-remote', '--tags', 'origin', 'refs/tags/v*-canary*'],
        { cwd: ROOT, encoding: 'utf8' },
    )
        .split('\n')
        .map(
            (line) => /refs\/tags\/(v\d+\.\d+\.\d+)-canary\d+$/.exec(line)?.[1],
        )
        .filter(Boolean);
}

/** The highest of some plain `vX.Y.Z` tags. */
function highest(tags) {
    return tags
        .toSorted((a, b) => a.localeCompare(b, 'en', { numeric: true }))
        .at(-1);
}

const pending = readdirSync(join(CHANGES, 'unreleased')).filter((name) =>
    name.endsWith('.yaml'),
);
if (pending.length === 0 && !canary) {
    process.exit(0);
}

const release = existsSync(RELEASE_AS)
    ? readFileSync(RELEASE_AS, 'utf8').trim()
    : changie('next', pending.length === 0 ? 'patch' : 'auto');
if (!/^v\d+\.\d+\.\d+$/.test(release)) {
    throw new Error(`Release version must look like v1.2.3, got "${release}"`);
}
const tag = canary
    ? `${highest([release, ...publishedCanaryReleases()])}${canarySuffix()}`
    : release;

changie('batch', tag);
changie('merge');
rmSync(RELEASE_AS, { force: true });

const version = tag.slice(1);
let pkg = readFileSync(PACKAGE_JSON, 'utf8').replace(
    /^(\s*"version":\s*")[^"]*(")/m,
    `$1${version}$2`,
);
if (canary) {
    pkg = pkg
        .replace(/^(\s*"name":\s*"[^"]*)(")/m, '$1-canary$2')
        .replace(/^(\s*"productName":\s*"[^"]*)(")/m, '$1 Canary$2');
}
writeFileSync(PACKAGE_JSON, pkg);

const output = `version=${version}\n`;
if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, output);
} else {
    process.stdout.write(output);
}
