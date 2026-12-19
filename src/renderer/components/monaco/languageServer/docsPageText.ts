import * as vscode from 'vscode';
import {
    DOCS_PAGE_SCHEME,
    parseDocsPageUri,
} from '../../../../shared/dsl/docsIndex';
import { moduleEntries } from '../../../../shared/dsl/dslModuleDocs';
import { GLOBAL_ENTRIES } from '../../../../shared/dsl/globalDocs';
import type { ReferenceEntry } from '../../../../shared/dsl/referenceDocs';
import type { Schemas } from '../../../../shared/dsl/schemaTypeResolver';
import { getTypeDoc } from '../../../../shared/dsl/typeDocs';
import { songDocsText } from '../../../../shared/song/songApi';
import {
    VIDEO_CHAIN,
    VIDEO_DOCS,
    VIDEO_INTRO,
} from '../../../../shared/dsl/videoDocs';
import type { DocsTarget } from '../../../../shared/languageTooling';

const page = (...parts: (string | undefined)[]): string =>
    parts.filter(Boolean).join('\n\n');

const entryPage = (
    name: string,
    entries: readonly ReferenceEntry[],
): string => {
    const entry = entries.find((e) => e.name === name);
    return entry ? page(entry.signature, entry.docs.description) : name;
};

function videoPage(name: string): string | undefined {
    if (name === '$v') {
        return page(name, VIDEO_INTRO.description);
    }
    const doc = name.startsWith('.')
        ? VIDEO_CHAIN.find((d) => `.${d.name}` === name)
        : VIDEO_DOCS.find((d) => `$v.${d.name}` === name);
    return doc && page(...doc.declarations, doc.description);
}

/**
 * What a docs page says in short, shown where an editor can show only text:
 * a peek, or a list of definitions.
 */
export function docsPageText(
    { name, symbolType }: DocsTarget,
    schemas: Schemas,
): string {
    switch (symbolType) {
        case 'module':
            return entryPage(name, moduleEntries(schemas));
        case 'global':
            return entryPage(name, GLOBAL_ENTRIES);
        case 'video':
            return videoPage(name) ?? name;
        case 'song':
            return songDocsText(name) ?? name;
        case 'type': {
            const doc = getTypeDoc(name);
            return page(doc?.definition ?? name, doc?.description);
        }
        case 'namespace':
            return page(
                name,
                schemas
                    .filter((s) => s.name.startsWith(`${name}.`))
                    .map((s) => `${s.name}: ${s.docs.summary}`)
                    .join('\n'),
            );
    }
}

/** Serves the text of docs pages, which exist only in the Docs panel. */
export function registerDocsPageText(schemas: Schemas): vscode.Disposable {
    return vscode.workspace.registerTextDocumentContentProvider(
        DOCS_PAGE_SCHEME,
        {
            provideTextDocumentContent(uri) {
                const target = parseDocsPageUri(uri.toString());
                return target && docsPageText(target, schemas);
            },
        },
    );
}
