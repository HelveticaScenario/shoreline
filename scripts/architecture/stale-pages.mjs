/**
 * Finds the architecture pages a change may have made out of date: the ones
 * that cover a changed file and are not changed themselves.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const MAP = 'ARCHITECTURE.md';

/** Files whose changes never alter what a page says. */
const IGNORED =
    /\.mdx?$|\.generated\.ts$|\.test\.tsx?$|(?:^|\/)(?:__tests__|__fixtures__|tests)\//;

/** Runs git in `cwd` and returns the lines it prints. */
export function gitLines(cwd, ...args) {
    return execFileSync('git', ['-c', 'core.quotePath=false', ...args], {
        cwd,
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'pipe'],
    })
        .split('\n')
        .filter(Boolean);
}

/** Each path a page covers, with that page. Folders end in `/`. */
function readCovers(root) {
    const pages = gitLines(
        root,
        'ls-files',
        '--cached',
        '--others',
        '--exclude-standard',
        '--',
        '**/ARCHITECTURE.md',
    ).filter((page) => page !== MAP);
    return pages.flatMap((page) => {
        const text = readFileSync(path.join(root, page), 'utf8');
        const line = /^\*\*Covers:\*\*(.*)$/m.exec(text)?.[1] ?? '';
        return [...line.matchAll(/`([^`]+)`/g)].map(([, covered]) => ({
            covered,
            page,
        }));
    });
}

/** The page whose covered path is the closest to `file`, if any covers it. */
function pageOf(covers, file) {
    return covers
        .filter(({ covered }) =>
            covered.endsWith('/') ? file.startsWith(covered) : file === covered,
        )
        .reduce(
            (closest, next) =>
                next.covered.length > (closest?.covered.length ?? 0)
                    ? next
                    : closest,
            undefined,
        )?.page;
}

/**
 * The pages to look at again after `changed`, each with the changed files it
 * covers. Paths are from the repo root.
 */
export function stalePages(root, changed) {
    const covers = readCovers(root);
    const stale = new Map();
    for (const file of changed) {
        const page = IGNORED.test(file) ? undefined : pageOf(covers, file);
        if (page && !changed.includes(page)) {
            stale.set(page, [...(stale.get(page) ?? []), file]);
        }
    }
    return stale;
}

/** Lists `stale` for a message, with a few of the files behind each page. */
export function describe(stale) {
    return [...stale]
        .map(([page, files]) => {
            const more =
                files.length > 3 ? `, and ${files.length - 3} more` : '';
            return `- ${page} (${files.slice(0, 3).join(', ')}${more})`;
        })
        .join('\n');
}
