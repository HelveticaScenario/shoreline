import { basename } from 'node:path';
import type { ModuleSchema } from '@modular/core';
import {
    SpanMapFeature,
    type CallExpression,
    type Node as RemoteNode,
    type SourceFile,
} from 'typescript-7/ast';
import {
    isCallExpression,
    isPropertyAccessExpression,
} from 'typescript-7/ast/is';
import {
    TypeFlags,
    type Checker,
    type Program,
    type Signature,
} from 'typescript-7/async';
import {
    isIdentifier,
    type ScopeIndex,
    type ShorelineNode,
    moduleNames,
    oncePer,
    openParen,
    schemasByName,
} from '@shoreline/lang';
import type { CheckerContext } from '../checker';
import type { OpenDocumentState } from '../documentStore';
import { walkRemote } from '../remoteWalk';
import { libCall } from './libCall';
import { LibIndex, type LibCallable } from './libIndex';
import { moduleCall } from './moduleCall';
import type { ResolvedCall } from './resolvedCall';

interface CachedIndex {
    index: LibIndex;
    text: string;
}

/** What one set of declarations has told the server so far. */
interface LibCache {
    indices: Map<string, CachedIndex>;
    /** By the declaration's file and place in it. */
    callables: Map<string, LibCallable | null>;
}

const cacheOf = oncePer((_schemas: readonly ModuleSchema[]): LibCache => ({
    callables: new Map(),
    indices: new Map(),
}));

/**
 * Return the `LibIndex` for `file`, rebuilding if its text changed (e.g. when
 * `tsc --lsp` finishes reloading `shoreline.d.ts` after startup). Never caches
 * an empty placeholder file (`export {};\n`), which would otherwise poison
 * control quick fixes for the lifetime of the server.
 */
function indexForFile(
    cache: LibCache,
    file: SourceFile,
    aliasKey?: string,
): LibIndex {
    const existing = cache.indices.get(file.fileName);
    if (existing && existing.text === file.text) {
        if (aliasKey && cache.indices.get(aliasKey) !== existing) {
            cache.indices.set(aliasKey, existing);
        }
        return existing.index;
    }
    const index = new LibIndex(file);
    if (!index.isEmpty) {
        if (existing) {
            cache.callables.clear();
        }
        const entry: CachedIndex = { index, text: file.text };
        cache.indices.set(file.fileName, entry);
        if (aliasKey) {
            cache.indices.set(aliasKey, entry);
        }
    }
    return index;
}

async function indexOf(
    cache: LibCache,
    program: Program,
    libPath: string,
): Promise<LibIndex | null> {
    const known = cache.indices.get(libPath);
    if (known) {
        return known.index;
    }
    const file = await program.getSourceFile(libPath);
    if (!file) {
        return null;
    }
    return indexForFile(cache, file, libPath);
}

/** The calls in `root`, by where their argument lists start. */
function callsByArguments(root: RemoteNode): Map<number, CallExpression> {
    const calls = new Map<number, CallExpression>();
    walkRemote(root, (node) => {
        if (isCallExpression(node)) {
            calls.set(node.arguments.pos, node);
        }
    });
    return calls;
}

/**
 * Whether `root` can hold a value of the DSL. A name nobody declares may be a
 * misspelt `Math`, whose methods have the names of others.
 */
function canBeDsl(root: ShorelineNode, scopes: ScopeIndex): boolean {
    return (
        !isIdentifier(root) ||
        root.start === root.end ||
        root.name.startsWith('$') ||
        scopes.resolve(root) !== null
    );
}

/**
 * What a method of a value of unknown type is by its name alone. A dot before
 * a function's name in broken text makes it one too.
 */
function guessedMethod(
    call: ShorelineNode,
    index: LibIndex,
    scopes: ScopeIndex,
): LibCallable | null {
    if (!('callee' in call)) {
        return null;
    }
    const { methods, root } = moduleNames(call.callee, scopes);
    const [method] = methods;
    if (!method || !canBeDsl(root, scopes)) {
        return null;
    }
    for (const { name } of methods.toReversed()) {
        const known = index.chain(name) ?? index.function(name);
        if (known) {
            return known;
        }
    }
    return (
        index.method('audio', method.name) ?? index.method('video', method.name)
    );
}

/** Whether `call` is a method of a value whose type is `any` or an error. */
async function isMethodOfAny(
    checker: Checker,
    call: CallExpression,
): Promise<boolean> {
    const { expression } = call;
    if (!isPropertyAccessExpression(expression)) {
        return false;
    }
    const type = await checker.getTypeAtLocation(expression.expression);
    return (type.flags & TypeFlags.Any) !== 0;
}

/**
 * The params the arguments of `calls` set, for those that call the DSL: what
 * the checker resolves each to says which function or method it is.
 */
export async function resolveCalls(
    context: CheckerContext,
    { scopes, text: source }: OpenDocumentState,
    calls: readonly ShorelineNode[],
    { libPath, schemas }: { libPath: string; schemas: readonly ModuleSchema[] },
): Promise<ReadonlyMap<ShorelineNode, ResolvedCall>> {
    const { checker, program, sourceFile } = context;
    const remote = callsByArguments(sourceFile);
    const found = calls.flatMap((call) => {
        const open = openParen(call, source);
        const start =
            open === null
                ? null
                : context.toVirtual(open, SpanMapFeature.CodeActions);
        const node = start === null ? undefined : remote.get(start + 1);
        return node ? [{ call, node }] : [];
    });
    const signatures = await Promise.all(
        found.map(({ node }) => checker.getResolvedSignature(node)),
    );
    const cache = cacheOf(schemas);
    const byName = schemasByName(schemas);
    const libName = basename(libPath).toLowerCase();

    const declared = async ({
        declaration,
    }: Signature): Promise<LibCallable | null> => {
        if (
            !declaration ||
            basename(declaration.path).toLowerCase() !== libName
        ) {
            return null;
        }
        const key = `${declaration.index} ${declaration.path}`;
        const known = cache.callables.get(key);
        if (known !== undefined) {
            return known;
        }
        const node = await declaration.resolve();
        const file = node?.getSourceFile();
        if (!node || !file) {
            return null;
        }
        const index = indexForFile(cache, file, libPath);
        const callable = index.at(node.pos);
        if (!index.isEmpty) {
            cache.callables.set(key, callable);
        }
        return callable;
    };

    const resolved = new Map<ShorelineNode, ResolvedCall>();
    for (const [i, { call, node }] of found.entries()) {
        let callable = await declared(signatures[i]);
        if (
            !signatures[i].declaration &&
            (await isMethodOfAny(checker, node))
        ) {
            const index = await indexOf(cache, program, libPath);
            callable = index && guessedMethod(call, index, scopes);
        }
        if (!callable) {
            continue;
        }
        const { chain, name } = callable;
        const schema = byName.get(chain ? `$${chain}` : name);
        const params = schema
            ? moduleCall(schema, chain !== null)
            : libCall(callable, byName);
        if (params) {
            resolved.set(call, params);
        }
    }
    return resolved;
}
