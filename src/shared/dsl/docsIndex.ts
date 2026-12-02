import type { ModuleSchema } from '@modular/core';
import {
    LineIndex,
    forEachChildNode,
    isIdentifier,
    isNode,
    parseShoreline,
    type ShorelineNode,
} from '@shoreline/lang';
import { dslModules } from './dslModuleDocs';
import { GLOBAL_ENTRIES } from './globalDocs';
import {
    CLOCK_GLOBAL,
    CLOCK_MODULE,
    chainedOutputsTypeName,
    qualifiedMultiOutputInterfaceName,
} from './libTypeNames';
import { functionName } from './referenceDocs';
import { DOCS_ALIASES, isDslType } from './typeDocs';
import { VIDEO_CHAIN, VIDEO_DOCS } from './videoDocs';

export type DocsSymbolType =
    'type' | 'module' | 'namespace' | 'global' | 'video';

export interface DocsTarget {
    symbolType: DocsSymbolType;
    name: string;
}

export interface DocsIndexEntry {
    qualifiedName: string;
    pageId: string;
    target: DocsTarget;
    startOffset: number;
    endOffset: number;
    /** 0-based start line in `shoreline.d.ts`. */
    line: number;
    /** 0-based start character in `shoreline.d.ts`. */
    character: number;
}

export interface DocsIndex {
    bySymbol: Record<string, DocsTarget>;
    entries: DocsIndexEntry[];
}

export const DOCS_PAGE_SCHEME = 'shoreline-docs-page';

export function docsPageId(target: DocsTarget): string {
    return `${encodeURIComponent(target.symbolType)}/${encodeURIComponent(target.name)}`;
}

export function docsPageUri(target: DocsTarget): string {
    return `${DOCS_PAGE_SCHEME}:///${docsPageId(target)}`;
}

export function parseDocsPageUri(uri: string): DocsTarget | null {
    const prefix = `${DOCS_PAGE_SCHEME}:///`;
    if (!uri.startsWith(prefix)) {
        return null;
    }
    const rest = uri.slice(prefix.length).split(/[?#]/, 1)[0];
    const slash = rest.indexOf('/');
    if (slash < 0) {
        return null;
    }
    const symbolType = decodeURIComponent(rest.slice(0, slash));
    const name = decodeURIComponent(rest.slice(slash + 1));
    if (
        symbolType !== 'type' &&
        symbolType !== 'module' &&
        symbolType !== 'namespace' &&
        symbolType !== 'global' &&
        symbolType !== 'video'
    ) {
        return null;
    }
    return { name, symbolType };
}

interface DocsNames {
    modules: ReadonlySet<string>;
    namespaces: ReadonlySet<string>;
    outputTypes: ReadonlyMap<string, string>;
}

const VIDEO_NAMES = new Set(['$v', ...VIDEO_DOCS.map((d) => `$v.${d.name}`)]);
const VIDEO_CHAIN_NAMES = new Set(VIDEO_CHAIN.map((m) => m.name));
const VIDEO_RECEIVERS = new Set(['VideoSignal', 'VideoFile']);
const GLOBAL_NAMES = new Set(GLOBAL_ENTRIES.map((e) => e.name));
const CHAIN_PREFIX = 'ModuleChain';

function pascal(path: string): string {
    return path
        .split(/[^a-zA-Z0-9]/)
        .filter(Boolean)
        .map((w) => w[0].toUpperCase() + w.slice(1))
        .join('');
}

function buildDocsNames(schemas: readonly ModuleSchema[]): DocsNames {
    return {
        modules: new Set([
            ...schemas.map((s) => s.name),
            ...dslModules(schemas).map(functionName),
            ...(schemas.some((s) => s.name === CLOCK_MODULE)
                ? [CLOCK_GLOBAL]
                : []),
        ]),
        namespaces: new Set(
            schemas.flatMap((s) => {
                const segments = s.name.split('.');
                return segments
                    .slice(1)
                    .map((_, i) => segments.slice(0, i + 1).join('.'));
            }),
        ),
        outputTypes: new Map(
            schemas.flatMap((s) => {
                const module = s.name === CLOCK_MODULE ? CLOCK_GLOBAL : s.name;
                return [
                    qualifiedMultiOutputInterfaceName(s),
                    chainedOutputsTypeName(s),
                ].map((n): [string, string] => [n, module]);
            }),
        ),
    };
}

function resolveName(name: string, names: DocsNames): DocsTarget | null {
    if (isDslType(name)) {
        return { name, symbolType: 'type' };
    }
    const alias = DOCS_ALIASES[name];
    if (alias) {
        return alias;
    }
    if (names.modules.has(name)) {
        return { name, symbolType: 'module' };
    }
    const outputsOf = names.outputTypes.get(name);
    if (outputsOf) {
        return resolveName(outputsOf, names);
    }
    if (VIDEO_NAMES.has(name)) {
        return { name, symbolType: 'video' };
    }
    if (name.startsWith(CHAIN_PREFIX) && name !== CHAIN_PREFIX) {
        const rest = name.slice(CHAIN_PREFIX.length);
        const ns = [...names.namespaces].find((n) => pascal(n) === rest);
        if (ns) {
            return { name: ns, symbolType: 'namespace' };
        }
    }
    if (names.namespaces.has(name)) {
        return { name, symbolType: 'namespace' };
    }
    if (GLOBAL_NAMES.has(name)) {
        return { name, symbolType: 'global' };
    }
    return null;
}

function resolveDeclaration(
    qualified: string,
    names: DocsNames,
): DocsTarget | null {
    const direct = resolveName(qualified, names);
    if (direct) {
        return direct;
    }
    const dot = qualified.lastIndexOf('.');
    if (dot < 0) {
        return null;
    }
    const container = qualified.slice(0, dot);
    const member = qualified.slice(dot + 1);
    if (VIDEO_RECEIVERS.has(container) && VIDEO_CHAIN_NAMES.has(member)) {
        return { name: `.${member}`, symbolType: 'video' };
    }
    if (container.startsWith(CHAIN_PREFIX)) {
        const rest = container.slice(CHAIN_PREFIX.length);
        const ns =
            rest === ''
                ? ''
                : [...names.namespaces].find((n) => pascal(n) === rest);
        return ns === undefined
            ? null
            : resolveName(ns ? `${ns}.${member}` : `$${member}`, names);
    }
    return resolveName(`$${member}`, names) ?? resolveName(container, names);
}

/**
 * Builds `docs-index.json` alongside `shoreline.d.ts` by indexing every
 * declared symbol and its exact UTF-16 span using `@shoreline/lang`.
 */
export function buildDocsIndex(
    libSource: string,
    schemas: readonly ModuleSchema[],
): DocsIndex {
    const names = buildDocsNames(schemas);
    const lines = new LineIndex(libSource);
    const parsed = parseShoreline(libSource, { recover: true });
    const entries: DocsIndexEntry[] = [];
    const bySymbol: Record<string, DocsTarget> = {};

    const record = (qualifiedName: string, spanNode: ShorelineNode): void => {
        const target = resolveDeclaration(qualifiedName, names);
        if (!target) {
            return;
        }
        const pos = lines.positionAt(spanNode.start);
        entries.push({
            character: pos.character,
            endOffset: spanNode.end,
            line: pos.line,
            pageId: docsPageId(target),
            qualifiedName,
            startOffset: spanNode.start,
            target,
        });
        bySymbol[qualifiedName] = target;
    };

    const visit = (node: ShorelineNode, scope: string[]): void => {
        if (node.type === 'TSModuleDeclaration') {
            // `declare global { ... }` has id.name === 'global' -> transparent
            const id = node.id as ShorelineNode | undefined;
            const modName = isIdentifier(id) ? id.name : null;
            const nextScope =
                modName && modName !== 'global' ? [...scope, modName] : scope;
            if (modName && modName !== 'global' && id) {
                record(nextScope.join('.'), id);
            }
            if (isNode(node.body)) {
                visit(node.body, nextScope);
            }
            return;
        }

        if (
            (node.type === 'TSInterfaceDeclaration' ||
                node.type === 'TSTypeAliasDeclaration' ||
                node.type === 'ClassDeclaration' ||
                node.type === 'FunctionDeclaration' ||
                node.type === 'TSDeclareFunction') &&
            isIdentifier(node.id)
        ) {
            const q = [...scope, node.id.name].join('.');
            record(q, node.id);
            if (node.type === 'TSInterfaceDeclaration' && isNode(node.body)) {
                visit(node.body, [...scope, node.id.name]);
                return;
            }
            if (node.type === 'ClassDeclaration' && isNode(node.body)) {
                visit(node.body, [...scope, node.id.name]);
                return;
            }
            return;
        }

        if (
            node.type === 'VariableDeclaration' &&
            Array.isArray(node.declarations)
        ) {
            for (const decl of node.declarations) {
                if (isNode(decl) && isIdentifier(decl.id)) {
                    const q = [...scope, decl.id.name].join('.');
                    record(q, decl.id);
                    if (isNode(decl.id.typeAnnotation)) {
                        visit(decl.id.typeAnnotation, [...scope, decl.id.name]);
                    }
                }
            }
            return;
        }

        if (
            (node.type === 'TSPropertySignature' ||
                node.type === 'TSMethodSignature' ||
                node.type === 'PropertyDefinition' ||
                node.type === 'MethodDefinition') &&
            isIdentifier(node.key) &&
            scope.length > 0
        ) {
            const q = [...scope, node.key.name].join('.');
            record(q, node.key);
            if (isNode(node.typeAnnotation)) {
                visit(node.typeAnnotation, [...scope, node.key.name]);
            }
            return;
        }

        forEachChildNode(node, (child) => {
            visit(child, scope);
        });
    };

    visit(parsed.program, []);

    // Also register direct lookups for all known DSL names (modules, types, globals, namespaces)
    for (const mod of names.modules) {
        const t = resolveName(mod, names);
        if (t) {
            bySymbol[mod] = t;
        }
    }
    for (const ns of names.namespaces) {
        const t = resolveName(ns, names);
        if (t) {
            bySymbol[ns] = t;
        }
    }
    for (const g of GLOBAL_NAMES) {
        const t = resolveName(g, names);
        if (t) {
            bySymbol[g] = t;
        }
    }
    for (const v of VIDEO_NAMES) {
        const t = resolveName(v, names);
        if (t) {
            bySymbol[v] = t;
        }
    }
    for (const [alias, target] of Object.entries(DOCS_ALIASES)) {
        bySymbol[alias] = target;
    }

    entries.sort((a, b) => a.startOffset - b.startOffset);

    return { bySymbol, entries };
}

/** Looks up the DocsTarget at a 0-based `(line, character)` inside `shoreline.d.ts`. */
export function lookupDocsTargetAtPosition(
    index: DocsIndex,
    libLines: LineIndex,
    line: number,
    character: number,
): DocsTarget | null {
    const offset = libLines.offsetAt(line, character);
    // Binary search for innermost entry covering `offset`
    let best: DocsIndexEntry | null = null;
    for (const entry of index.entries) {
        if (entry.startOffset > offset) {
            break;
        }
        if (offset <= entry.endOffset) {
            if (
                !best ||
                entry.endOffset - entry.startOffset <=
                    best.endOffset - best.startOffset
            ) {
                best = entry;
            }
        }
    }
    return best?.target ?? null;
}

/** Looks up a DocsTarget by symbol name (for `{@link Name}` rewriting). */
export function lookupDocsTargetByName(
    index: DocsIndex,
    name: string,
): DocsTarget | null {
    const clean = name.replace(/^`+|`+$/g, '').trim();
    return index.bySymbol[clean] ?? null;
}
