import type { LineIndex, SourceSpan } from '@shoreline/lang';
import { isDocsSymbolType, type DocsTarget } from '../languageTooling';

/** A declaration in `shoreline.d.ts`, comment included, and its Docs page. */
export interface DocsIndexEntry extends SourceSpan {
    /** Qualified by the namespace or type it is in: `$mi.chorus`, `ModuleChain.lpf`. */
    name: string;
    page: DocsTarget;
    /** The type whose members this one has besides its own. */
    base?: string;
}

export interface DocsIndex {
    bySymbol: Record<string, DocsTarget>;
    /** By start, an enclosing declaration before those in it. */
    entries: DocsIndexEntry[];
    /** Same as `entries`, for `shoreline-v2.d.ts`. */
    entriesV2?: DocsIndexEntry[];
}

export const DOCS_PAGE_SCHEME = 'shoreline-docs-page';

/** The editor writes its URIs with fewer slashes than the server does. */
const DOCS_PAGE_URI = new RegExp(
    `^${DOCS_PAGE_SCHEME}:(?://)?/([a-z]+)/([^?#]+)`,
);

export function docsPageUri(target: DocsTarget): string {
    return `${DOCS_PAGE_SCHEME}:///${target.symbolType}/${encodeURIComponent(target.name)}`;
}

export function parseDocsPageUri(uri: string): DocsTarget | null {
    const found = DOCS_PAGE_URI.exec(uri);
    if (!found) {
        return null;
    }
    try {
        const name = decodeURIComponent(found[2]);
        return isDocsSymbolType(found[1])
            ? { name, symbolType: found[1] }
            : null;
    } catch {
        return null;
    }
}

/**
 * The Docs page of whatever `shoreline.d.ts` (or `shoreline-v2.d.ts` when
 * `v2` is true) declares at a 0-based position: the page of the innermost
 * documented declaration around it.
 */
export function lookupDocsTargetAtPosition(
    { entries, entriesV2 }: DocsIndex,
    libLines: LineIndex,
    line: number,
    character: number,
    v2 = false,
): DocsTarget | null {
    const list = v2 ? (entriesV2 ?? []) : entries;
    const offset = libLines.offsetAt(line, character);
    const entry = list.findLast((e) => e.start <= offset && offset < e.end);
    return entry?.page ?? null;
}

/** The page `symbol` has itself, or that the type it comes from gives it. */
function ownPage(index: DocsIndex, symbol: string): DocsTarget | null {
    const { bySymbol, entries } = index;
    if (Object.hasOwn(bySymbol, symbol)) {
        return bySymbol[symbol];
    }
    const dot = symbol.lastIndexOf('.');
    const owner = symbol.slice(0, Math.max(dot, 0));
    const base = entries.find((e) => e.base && e.name === owner)?.base;
    return base ? ownPage(index, base + symbol.slice(dot)) : null;
}

/**
 * The Docs page of `name` as a `{@link}` writes it. A member without a page
 * of its own (`CollectionWithRange.range`) is on its owner's.
 */
export function lookupDocsTargetByName(
    index: DocsIndex,
    name: string,
): DocsTarget | null {
    let symbol = name.replace(/^`+|`+$/g, '').trim();
    while (true) {
        const found = ownPage(index, symbol);
        if (found) {
            return found;
        }
        const dot = symbol.lastIndexOf('.');
        if (dot < 0) {
            return null;
        }
        symbol = symbol.slice(0, dot);
    }
}
