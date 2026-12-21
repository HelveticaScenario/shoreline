import { existsSync, globSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(import.meta.dirname, '../../..');
const MAP = 'ARCHITECTURE.md';
const PAGES = globSync([MAP, '{src,crates,native,e2e}/**/ARCHITECTURE.md'], {
    cwd: ROOT,
});

const FILE_NAME = /[\w@./-]+\.(?:css|json|md|mjs|mts|rs|toml|tsx?)\b/g;
const FOLDER = /`([\w@.-]+(?:\/[\w@.-]+)*\/)`/g;
const ROOTED_PATH = /`((?:src|crates|native|e2e|scripts)\/[\w@./-]+)`/g;
const LINK = /\]\(([^)#\s]+)[^)]*\)/g;

/** The files and folders a page names, wherever in it they appear. */
function namedPaths(text: string): string[] {
    return [
        ...text.matchAll(FILE_NAME).map(([name]) => name),
        ...text.matchAll(FOLDER).map(([, name]) => name),
        ...text.matchAll(ROOTED_PATH).map(([, name]) => name),
    ];
}

/** The pages and files a page links to, as paths from the repo root. */
function linkedPaths(page: string, text: string): string[] {
    return [...text.matchAll(LINK)]
        .map(([, target]) => target)
        .filter((target) => !/^[a-z]+:/.test(target))
        .map((target) => path.join(path.dirname(page), target));
}

const read = (page: string) => readFileSync(path.join(ROOT, page), 'utf8');

describe('architecture pages', () => {
    it.each(PAGES)('%s names only files that exist', (page) => {
        const text = read(page);
        const folder = path.dirname(page);
        const missingNames = namedPaths(text).filter(
            (name) =>
                !existsSync(path.join(ROOT, folder, name)) &&
                !existsSync(path.join(ROOT, name)),
        );
        const missingLinks = linkedPaths(page, text).filter(
            (target) => !existsSync(path.join(ROOT, target)),
        );
        expect([...new Set([...missingNames, ...missingLinks])]).toEqual([]);
    });

    it('each say what they cover', () => {
        const covers = /^\*\*Covers:\*\* `[^`]+`(?:, `[^`]+`)*$/m;
        expect(PAGES.filter((p) => p !== MAP && !covers.test(read(p)))).toEqual(
            [],
        );
    });

    it('are all linked from the map', () => {
        const linked = linkedPaths(MAP, read(MAP));
        expect(PAGES.filter((p) => p !== MAP && !linked.includes(p))).toEqual(
            [],
        );
    });
});
