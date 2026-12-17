import {
    CompletionItemKind,
    CompletionTriggerKind,
    type CompletionContext,
    type CompletionItem,
    type CompletionList,
    type CompletionParams,
    type ServerCapabilities,
} from 'vscode-languageserver-protocol';
import { SpanMapFeature } from 'typescript-7/ast';
import { SymbolFlags } from 'typescript-7/async';
import {
    bindingReadAt,
    isTrackStatement,
    isValueBindingStatement,
    listedStatements,
    nodesAround,
    nodesAt,
    stringAt,
    valueBindingVarName,
    type AnalyzedBinding,
} from '@shoreline/lang';
import { assetCompletions } from './assetCompletions';
import { HINT_TIMEOUT_MS } from './checker';
import {
    toPatchRange,
    toVirtualPosition,
    type OpenDocumentState,
} from './documentStore';
import { bindingTypes, rewrittenDocs } from './hover';
import { FILE_START } from './lspHelpers';
import { groupCompletions } from './groupCompletions';
import { midiStringCompletions, midiValueCompletions } from './midiCompletions';
import { moduleLabels } from './moduleItems';
import type { RequestContext, ServerServices } from './serverServices';
import { withoutGeneratedNames } from './tscMessages';
import { askTsc } from './tscQuery';

/** Typed before a MIDI device, and before much else that has no completions. */
const DEVICE_TRIGGER = ':';
/** Typed before a `.sl2` `~name` value binding reference. */
const VALUE_BINDING_TRIGGER = '~';

/** The ones tsc answers; it fails on any other. */
const TSC_TRIGGERS = ['.', '"', "'", '`', '/', '#'];

export const COMPLETION_CAPABILITIES: ServerCapabilities = {
    completionProvider: {
        resolveProvider: true,
        triggerCharacters: [
            ...TSC_TRIGGERS,
            DEVICE_TRIGGER,
            VALUE_BINDING_TRIGGER,
        ],
    },
};

/** Items this server knows, and whether nothing else can go there. */
interface DirectCompletions {
    items: CompletionItem[];
    only: boolean;
    /** Whether `items` are `.sl2` `~name` value bindings awaiting type details. */
    valueBindings?: boolean;
}

const NONE: DirectCompletions = { items: [], only: false };

const TILDE_PREFIX_RE = /~([\p{ID_Start}$_][\p{ID_Continue}$\u200C\u200D]*)?$/u;

const EXPRESSION_CONTAINERS = new Set([
    'ArrayExpression',
    'BlockExpression',
    'CallExpression',
    'ObjectExpression',
]);

function valueBindingCompletions(
    doc: OpenDocumentState,
    offset: number,
): DirectCompletions | null {
    if (doc.parsed.dialect !== 'sl2') {
        return null;
    }
    const lineStart = doc.text.lastIndexOf('\n', offset - 1) + 1;
    const before = doc.text.slice(lineStart, offset);
    const match = TILDE_PREFIX_RE.exec(before);
    if (!match) {
        return null;
    }
    const tildeStart = lineStart + match.index;
    if (
        doc.parsed.comments.some(
            (c) => c.start <= tildeStart && tildeStart < c.end,
        )
    ) {
        return null;
    }
    const enclosing = nodesAround(
        doc.parsed.program,
        { end: tildeStart, start: tildeStart },
        { touching: true },
    );
    const innermost = enclosing.at(-1)?.node;
    if (
        innermost &&
        (innermost.type === 'TemplateElement' ||
            innermost.type === 'Literal' ||
            innermost.type === 'InvalidPatternQuote')
    ) {
        return null;
    }
    const onValueLabel = enclosing.some(
        ({ node }) =>
            isValueBindingStatement(node) &&
            node.label.start <= tildeStart &&
            tildeStart <= node.label.end,
    );
    if (onValueLabel) {
        return null;
    }
    const inBody = enclosing.some(({ node }) =>
        isTrackStatement(node) || isValueBindingStatement(node)
            ? node.label.end < tildeStart
            : EXPRESSION_CONTAINERS.has(node.type),
    );
    // At the start of a top-level statement a user is declaring `~name:`, not
    // referencing an existing binding. Inside blocks/calls/bodies, complete.
    if (before.slice(0, match.index).trim() === '' && !inBody) {
        return null;
    }
    const selfBinding = enclosing.find(
        ({ node }) =>
            isValueBindingStatement(node) && node.label.end < tildeStart,
    )?.node;
    const range = {
        end: doc.lines.positionAt(offset),
        start: doc.lines.positionAt(tildeStart),
    };
    return {
        items: doc.validation.validValueBindings
            .filter((binding) => binding !== selfBinding)
            .map((binding) => ({
                kind: CompletionItemKind.Constant,
                label: binding.label.raw,
                textEdit: { newText: binding.label.raw, range },
            })),
        only: true,
        valueBindings: true,
    };
}

function directCompletions(
    services: ServerServices,
    doc: OpenDocumentState,
    offset: number,
): DirectCompletions {
    const string = stringAt(doc.parsed, offset);
    if (string) {
        const devices = midiStringCompletions(services, doc, string);
        return devices
            ? { items: devices, only: true }
            : (assetCompletions(services, doc, string) ?? NONE);
    }
    const valueBindings = valueBindingCompletions(doc, offset);
    if (valueBindings) {
        return valueBindings;
    }
    const devices = midiValueCompletions(services, doc, offset);
    return devices
        ? { items: devices, only: false }
        : (groupCompletions(doc, offset) ?? NONE);
}

/** `context` as tsc takes it. */
function tscContext(
    context: CompletionContext | undefined,
): CompletionContext | undefined {
    return context?.triggerCharacter === undefined ||
        TSC_TRIGGERS.includes(context.triggerCharacter)
        ? context
        : { triggerKind: CompletionTriggerKind.Invoked };
}

/** Where in a patch a completion goes. */
interface CompletedPlace {
    /** In an `import … from`, which a patch cannot have. */
    inImport: boolean;
    /** Among the statements of a namespace, which can export. */
    inNamespace: boolean;
}

function completedPlace(
    doc: OpenDocumentState,
    offset: number,
): CompletedPlace {
    const path = nodesAt(doc.parsed.program, offset - 1);
    return {
        inImport: path.some(({ type }) => type === 'ImportDeclaration'),
        inNamespace:
            path.findLast((node) => listedStatements(node))?.type ===
            'TSModuleBlock',
    };
}

/** Whether a patch can have `item` at `place`. */
function canUse(
    { docRewriter }: ServerServices,
    { kind, label }: CompletionItem,
    { inNamespace }: CompletedPlace,
): boolean {
    switch (kind) {
        case CompletionItemKind.File:
        case CompletionItemKind.Folder:
            return false;
        case CompletionItemKind.Keyword:
            return label === 'export' ? inNamespace : label !== 'import';
        default:
            return !docRewriter.isInternalName(label);
    }
}

/** tsc's item as one of `doc`, or null for one the patch cannot use. */
function patchItem(
    services: ServerServices,
    doc: OpenDocumentState,
    item: CompletionItem,
    place: CompletedPlace,
    isModule: (label: string) => boolean,
): CompletionItem | null {
    if (!canUse(services, item, place)) {
        return null;
    }
    const { docRewriter } = services;
    const { textEdit, ...patch } = item;
    if (
        (item.kind === CompletionItemKind.Function ||
            item.kind === CompletionItemKind.Method) &&
        docRewriter.isExperimentalLabel(item.label) &&
        isModule(item.label)
    ) {
        patch.labelDetails = {
            ...item.labelDetails,
            description: 'experimental',
        };
    }
    if (!textEdit || !('range' in textEdit)) {
        return patch;
    }
    const range = toPatchRange(doc, textEdit.range, SpanMapFeature.Completion);
    return range
        ? { ...patch, textEdit: { newText: textEdit.newText, range } }
        : { ...patch, insertText: textEdit.newText };
}

async function tscCompletions(
    ctx: RequestContext,
    doc: OpenDocumentState,
    { context, position }: CompletionParams,
): Promise<CompletionList> {
    const { services } = ctx;
    const offset = doc.lines.offsetAt(position.line, position.character);
    const place = completedPlace(doc, offset);
    // No text of an empty patch is in the lowered code, which starts with it.
    const virtualPosition =
        doc.lowered.segments.length === 0
            ? FILE_START.start
            : toVirtualPosition(doc, position, SpanMapFeature.Completion);
    if (!virtualPosition || place.inImport) {
        return { isIncomplete: false, items: [] };
    }
    const answer = await askTsc<CompletionList | CompletionItem[]>(
        ctx,
        doc,
        'completion',
        { context: tscContext(context), position: virtualPosition },
    );
    const { isIncomplete, items } =
        answer && !Array.isArray(answer)
            ? answer
            : { isIncomplete: false, items: answer ?? [] };
    const isModule = moduleLabels(
        services.getSchemas(),
        doc,
        offset,
        new Set(items.map(({ label }) => label)),
    );
    return {
        isIncomplete,
        items: await withBindingDetails(
            ctx,
            doc,
            offset,
            items.flatMap(
                (item) => patchItem(services, doc, item, place, isModule) ?? [],
            ),
        ),
    };
}

/**
 * `items` with each `:=` name's detail: the name and its type as the patch
 * reads it. tsc's own detail calls such a name `let` and often `any`.
 */
async function withBindingDetails(
    ctx: RequestContext,
    doc: OpenDocumentState,
    offset: number,
    items: CompletionItem[],
): Promise<CompletionItem[]> {
    const { program } = doc.parsed;
    const { bindings } = doc.validation;
    const names = new Set(bindings.map(({ name }) => name));
    const named = new Map<CompletionItem, AnalyzedBinding>();
    for (const item of items) {
        const binding =
            item.kind === CompletionItemKind.Variable &&
            names.has(item.label) &&
            bindingReadAt(program, bindings, item.label, offset);
        if (binding) {
            named.set(item, binding);
        }
    }
    if (named.size === 0) {
        return items;
    }
    const types = await bindingTypes(ctx, doc, [...named.values()]).catch(
        () => new Map<AnalyzedBinding, string>(),
    );
    return items.map((item) => {
        const type = types.get(named.get(item)!);
        return type === undefined
            ? item
            : { ...item, detail: `${item.label}: ${type}` };
    });
}

async function withValueBindingDetails(
    { services, signal }: RequestContext,
    doc: OpenDocumentState,
    items: CompletionItem[],
): Promise<CompletionItem[]> {
    if (items.length === 0) {
        return items;
    }
    const types = await services.checker
        .withChecker(
            doc,
            { signal, timeoutMs: HINT_TIMEOUT_MS },
            async ({ api, checker, sourceFile }) => {
                const resolved: Promise<[string, string | null]>[] = [];
                {
                    using _batch = api.batchContext();
                    for (const { label } of items) {
                        const varName = valueBindingVarName(label.slice(1));
                        resolved.push(
                            (async (): Promise<[string, string | null]> => {
                                const symbol = await checker.resolveName(
                                    varName,
                                    SymbolFlags.Value,
                                    {
                                        document: sourceFile.fileName,
                                        position: sourceFile.end,
                                    },
                                );
                                if (!symbol) {
                                    return [label, null];
                                }
                                const type =
                                    await checker.getTypeOfSymbol(symbol);
                                const text = await checker.typeToString(type);
                                return [
                                    label,
                                    withoutGeneratedNames(text, doc),
                                ];
                            })(),
                        );
                    }
                }
                const map = new Map<string, string>();
                for (const [label, text] of await Promise.all(resolved)) {
                    if (text !== null) {
                        map.set(label, text);
                    }
                }
                return map;
            },
        )
        .catch(() => new Map<string, string>());
    return items.map((item) => {
        const type = types.get(item.label);
        return type === undefined
            ? item
            : { ...item, detail: `${item.label}: ${type}` };
    });
}

export async function handleCompletion(
    ctx: RequestContext,
    params: CompletionParams,
): Promise<CompletionList> {
    const doc = ctx.services.docs.get(params.textDocument.uri);
    if (!doc) {
        return { isIncomplete: false, items: [] };
    }
    const { items, only, valueBindings } = directCompletions(
        ctx.services,
        doc,
        doc.lines.offsetAt(params.position.line, params.position.character),
    );
    if (valueBindings) {
        return {
            isIncomplete: false,
            items: await withValueBindingDetails(ctx, doc, items),
        };
    }
    if (
        only ||
        params.context?.triggerCharacter === DEVICE_TRIGGER ||
        params.context?.triggerCharacter === VALUE_BINDING_TRIGGER
    ) {
        return { isIncomplete: false, items };
    }
    const rest = await tscCompletions(ctx, doc, params).catch((err: Error) => {
        if (items.length === 0 || ctx.signal.aborted) {
            throw err;
        }
        return { isIncomplete: true, items: [] };
    });
    return { ...rest, items: [...items, ...rest.items] };
}

export async function handleCompletionResolve(
    ctx: RequestContext,
    item: CompletionItem,
): Promise<CompletionItem> {
    // Only items that tsc gave have data. Without docs, an item is still good.
    if (item.data === undefined) {
        return item;
    }
    const resolved: CompletionItem | null = await ctx.services.bridge
        .request<CompletionItem | null>(
            'completionItem/resolve',
            item,
            ctx.signal,
        )
        .catch(() => null);
    if (!resolved) {
        return item;
    }
    // A detail the item has already is one this server gave it.
    const detail = item.detail ?? resolved.detail;
    const { documentation } = resolved;
    return documentation === undefined
        ? { ...item, detail }
        : { ...item, detail, documentation: rewrittenDocs(ctx, documentation) };
}
