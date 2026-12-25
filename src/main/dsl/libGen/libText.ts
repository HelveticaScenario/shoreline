import type { DocsIndexEntry } from '../../../shared/dsl/docsIndex';
import { DOCS_ALIASES, isDslType } from '../../../shared/dsl/typeDocs';
import type { DocsTarget } from '../../../shared/languageTooling';

/** Generated source: plain text, or parts that print one after another. */
export type LibText = string | LibParts;

interface LibParts {
    parts: readonly LibText[];
    separator: string;
    /** The declaration the parts make up, and the Docs page it is on. */
    documented?: Pick<DocsIndexEntry, 'base' | 'name' | 'page'>;
}

/** `parts`, each starting on its own line. */
export function libLines(parts: readonly LibText[]): LibText {
    return { parts, separator: '\n' };
}

/** `parts`, set apart by blank lines. */
export function libBlocks(parts: readonly LibText[]): LibText {
    return { parts, separator: '\n\n' };
}

/**
 * The declaration of `name`, comment included, one line or more per part.
 * Everything in it is on `page`, but for declarations in it on pages of
 * their own.
 */
export function documented(
    name: string,
    page: DocsTarget,
    ...parts: LibText[]
): LibParts {
    return { documented: { name, page }, parts, separator: '\n' };
}

/** `declaration`, a type that has every member of `base` besides its own. */
export function extending(
    base: string,
    { documented: entry, ...text }: LibParts,
): LibText {
    return { ...text, documented: entry && { ...entry, base } };
}

export const page = (
    symbolType: DocsTarget['symbolType'],
    name: string,
): DocsTarget => ({ name, symbolType });

/** The Types page card of `name`, or the entry `DOCS_ALIASES` says covers it. */
function declaredPage(name: string): DocsTarget {
    if (isDslType(name)) {
        return page('type', name);
    }
    if (name in DOCS_ALIASES) {
        return DOCS_ALIASES[name];
    }
    throw new Error(`The Docs panel has no entry for ${name}`);
}

/** The declaration of `name`, on the page the type docs give it. */
export function declared(name: string, ...parts: LibText[]): LibParts {
    return documented(name, declaredPage(name), ...parts);
}

/** `text` as source, with the span and page of every declaration in it. */
export function printLib(text: LibText): {
    source: string;
    entries: DocsIndexEntry[];
} {
    let source = '';
    const entries: DocsIndexEntry[] = [];
    const print = (node: LibText): void => {
        if (typeof node === 'string') {
            source += node;
            return;
        }
        const start = source.length;
        const entry = node.documented && {
            ...node.documented,
            end: start,
            start,
        };
        if (entry) {
            entries.push(entry);
        }
        node.parts.forEach((part, i) => {
            if (i > 0) {
                source += node.separator;
            }
            print(part);
        });
        if (entry) {
            entry.end = source.length;
        }
    };
    print(text);
    return { entries, source };
}
