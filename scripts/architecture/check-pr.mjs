#!/usr/bin/env node
/**
 * Fails a PR that changes code an architecture page covers, unless the PR
 * changes that page too or its description has a line that starts with
 * `Architecture:` and says why no page needs to change.
 *
 * Reads BASE_SHA, HEAD_SHA and PR_BODY.
 */
import { describe, gitLines, stalePages } from './stale-pages.mjs';

const { BASE_SHA, HEAD_SHA, PR_BODY = '' } = process.env;
if (!BASE_SHA || !HEAD_SHA) {
    console.error('Set BASE_SHA and HEAD_SHA to the commits to compare.');
    process.exit(2);
}

const root = process.cwd();
const changed = gitLines(
    root,
    'diff',
    '--name-only',
    '--no-renames',
    `${BASE_SHA}...${HEAD_SHA}`,
);
const stale = stalePages(root, changed);
const visible = PR_BODY.replace(/<!--[\s\S]*?-->/g, '');
const reason = /^[ \t*_-]*Architecture:[ \t*_]*(\S.*)$/im.exec(visible)?.[1];

if (stale.size === 0) {
    console.log('No architecture page needs another look.');
} else if (reason) {
    console.log(`No page update needed: ${reason.trim()}\n${describe(stale)}`);
} else {
    console.error(
        `This PR changes code that these architecture pages cover:\n${describe(stale)}\n\n` +
            'Read each page and update what is no longer true. If nothing is, add a line to ' +
            'the PR description that says why:\n\n' +
            '    Architecture: no update needed, <reason>',
    );
    process.exit(1);
}
