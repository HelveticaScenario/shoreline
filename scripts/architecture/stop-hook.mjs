#!/usr/bin/env node
/**
 * Claude Code Stop hook. When a session has changed code that an architecture
 * page covers and left the page alone, it asks the agent to look at the page
 * before finishing. It asks about each page once per session.
 */
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, gitLines, stalePages } from './stale-pages.mjs';

const input = JSON.parse(readFileSync(0, 'utf8'));
const [root] = gitLines(input.cwd, 'rev-parse', '--show-toplevel');
const [base] = gitLines(root, 'merge-base', 'HEAD', 'origin/master');

const branchFiles = new Set([
    ...gitLines(root, 'diff', '--name-only', '--no-renames', base),
    ...gitLines(root, 'ls-files', '--others', '--exclude-standard'),
]);

const startedAt = statSync(input.transcript_path).birthtimeMs;
const sessionFiles = [...branchFiles].filter((file) => {
    const stats = statSync(path.join(root, file), { throwIfNoEntry: false });
    return stats !== undefined && stats.mtimeMs >= startedAt;
});

const askedFile = path.join(
    tmpdir(),
    'shoreline-architecture-hook',
    `${path.basename(input.session_id)}.json`,
);

function readAsked() {
    try {
        return JSON.parse(readFileSync(askedFile, 'utf8'));
    } catch {
        return [];
    }
}

const asked = readAsked();
const stale = stalePages(root, sessionFiles);
for (const page of asked) {
    stale.delete(page);
}

if (stale.size > 0) {
    mkdirSync(path.dirname(askedFile), { recursive: true });
    writeFileSync(askedFile, JSON.stringify([...asked, ...stale.keys()]));
    console.log(
        JSON.stringify({
            decision: 'block',
            reason:
                `You changed code that these architecture pages cover:\n${describe(stale)}\n\n` +
                'Read each page and correct anything your change made untrue, keeping it short. ' +
                'If nothing is untrue, leave it alone and finish; a PR for this change then needs ' +
                'the line "Architecture: no update needed, <reason>" in its description.',
        }),
    );
}
