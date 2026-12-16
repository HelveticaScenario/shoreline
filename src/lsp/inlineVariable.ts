import type { ModuleSchema } from '@modular/core';
import type { CodeAction } from 'vscode-languageserver-protocol';
import { SpanMapFeature } from 'typescript-7/ast';
import { SymbolFlags } from 'typescript-7/async';
import {
    type Identifier,
    type ScopeIndex,
    type ValueBindingReference,
    type ValueBindingStatement,
    freeNames,
    inlinedText,
    inlineTarget,
    keepsMeaning,
    type InlineTarget,
} from '@shoreline/lang';
import { REFACTOR_TIMEOUT_MS, type CheckerContext } from './checker';
import type { OpenDocumentState } from './documentStore';
import { EditChecker } from './editCheck';
import { formatChangedStatements, minimalTextEdits } from './formatting';
import { versionedWorkspaceEdit } from './lspHelpers';
import type { RequestContext } from './serverServices';

const ANY_MEANING =
    SymbolFlags.Value | SymbolFlags.Type | SymbolFlags.Namespace;

/** Where `use`'s name begins in the lowered code. */
function virtualStart(
    use: Identifier | ValueBindingReference,
    context: CheckerContext,
): number | null {
    return context.toVirtual(use.start, SpanMapFeature.References);
}

/** Whether the checker finds the same uses of the variable. */
async function checkerAgrees(
    target: InlineTarget,
    context: CheckerContext,
): Promise<boolean> {
    const { checker, program, sourceFile } = context;
    const at = virtualStart(target.name, context);
    const file = sourceFile.fileName;
    const symbol =
        at === null ? undefined : await checker.getSymbolAtPosition(file, at);
    if (!symbol || symbol.declarations.length !== 1) {
        return false;
    }
    const handles = await checker.getReferencesToSymbolInFile(file, symbol);
    const nodes = await Promise.all(
        handles.map((handle) => handle.resolve(program.getProject())),
    );
    const found = new Set<number>();
    for (const node of nodes) {
        const mapped = node
            ? context.toOriginal({
                  end: node.end,
                  start: node.getStart(sourceFile),
              })
            : null;
        if (!mapped?.exact) {
            return false;
        }
        found.add(mapped.span.start);
    }
    const expected = new Set(
        [target.name, ...target.uses].map(({ start }) => start),
    );
    return (
        found.size === expected.size &&
        [...expected].every((start) => found.has(start))
    );
}

/** Whether each name in the value means the same at every use. */
async function namesMeanTheSame(
    target: InlineTarget,
    scopes: ScopeIndex,
    context: CheckerContext,
): Promise<boolean> {
    const { api, checker, sourceFile } = context;
    const places = [target.name, ...target.uses].map((use) =>
        virtualStart(use, context),
    );
    if (places.includes(null)) {
        return false;
    }
    const names = freeNames(target.value, scopes);
    const resolved: Promise<number | undefined>[][] = [];
    {
        using _batch = api.batchContext();
        for (const name of names) {
            resolved.push(
                places.map(async (position) => {
                    const symbol = await checker.resolveName(
                        name,
                        ANY_MEANING,
                        {
                            document: sourceFile.fileName,
                            position: position!,
                        },
                    );
                    return symbol?.id;
                }),
            );
        }
    }
    const ids = await Promise.all(resolved.map((all) => Promise.all(all)));
    return ids.every(([declared, ...used]) =>
        used.every((id) => id === declared),
    );
}

/** The words in the names of modules, which are methods of signals too. */
function wordsOf(schemas: readonly ModuleSchema[]): Set<string> {
    return new Set(
        schemas.flatMap(({ name }) => name.replace(/^\$/, '').split('.')),
    );
}

/**
 * Puts the value of the variable or `.sl2` `~name:` binding in place of each
 * use. Null when it names none, or the patch could then do something else.
 */
export async function computeInlineVariableRefactor(
    { services, signal }: RequestContext,
    doc: OpenDocumentState,
    name: Identifier | ValueBindingReference | ValueBindingStatement,
): Promise<CodeAction | null> {
    const { parsed, scopes } = doc;
    const target = inlineTarget(parsed, name);
    const schemas = services.getSchemas();
    if (
        !target ||
        !keepsMeaning(parsed.program, target, scopes, wordsOf(schemas))
    ) {
        return null;
    }
    const inlined = inlinedText(target, parsed, scopes);
    if (!inlined) {
        return null;
    }
    const edits = new EditChecker(doc, schemas);
    const code = edits.lowered(inlined.text);
    if (code === null) {
        return null;
    }
    const isSafe = await services.checker.withChecker(
        doc,
        { signal, timeoutMs: REFACTOR_TIMEOUT_MS },
        async (context) =>
            (await checkerAgrees(target, context)) &&
            (await namesMeanTheSame(target, scopes, context)) &&
            (await edits.hasTypes(context, code)),
    );
    if (!isSafe) {
        return null;
    }
    const formatted = await formatChangedStatements(
        inlined.text,
        inlined.spans,
        services.getSettings(),
        parsed.dialect,
    );
    return {
        edit: versionedWorkspaceEdit(doc, minimalTextEdits(doc, formatted)),
        kind: 'refactor.inline.variable',
        title: `Inline variable '${target.name.name}'`,
    };
}
