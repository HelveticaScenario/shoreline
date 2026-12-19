import {
    CompletionItemKind,
    MarkupKind,
    type CompletionItem,
    type CompletionList,
} from 'vscode-languageserver-protocol';
import {
    isIdentifier,
    nodesAt,
    parseShoreline,
    propertyKey,
    stringAt,
    type ShorelineNode,
    type SourceSpan,
    type StringAtCursor,
} from '@shoreline/lang';
import { formatTime } from '../../shared/historyFormat';
import { rangeFromOffsets } from '../lspHelpers';
import type { SongContext, SongScene } from '../protocol';
import { stringItem } from '../stringCompletions';
import type { SongDocument } from './songDocuments';

/** The song API calls whose first argument names a scene or a node. */
const CUE_CALLS: ReadonlySet<string> = new Set(['cue', 'queue']);
const SCOPE_CALLS: ReadonlySet<string> = new Set(['scope']);

const byName = new Intl.Collator(undefined, { numeric: true });

const calls = (node: ShorelineNode | undefined, names: ReadonlySet<string>) =>
    node?.type === 'CallExpression' &&
    isIdentifier(node.callee) &&
    names.has(node.callee.name);

/** Whether `node` is the first argument of a `cue` or `queue` call. */
const isCueRef = (node: ShorelineNode, call: ShorelineNode | undefined) =>
    calls(call, CUE_CALLS) &&
    call?.type === 'CallExpression' &&
    call.arguments[0] === node;

/** What a scene's completion shows: its time, then what its node changed. */
function sceneDocs({ nodeId, summary, ts }: SongScene): string {
    const changes = typeof summary === 'string' ? summary : summary.join(' · ');
    return `${formatTime(ts)} · ${changes}\n\nNode \`${nodeId}\``;
}

function sceneItems(
    doc: SongDocument,
    string: StringAtCursor,
    scenes: readonly SongScene[],
): CompletionItem[] {
    return [...scenes]
        .sort((a, b) => byName.compare(a.name, b.name))
        .map((scene, index) =>
            stringItem(doc, string, scene.name, {
                detail: `Scene · ${formatTime(scene.ts)}`,
                documentation: {
                    kind: MarkupKind.Markdown,
                    value: sceneDocs(scene),
                },
                kind: CompletionItemKind.Value,
                sortText: String(index).padStart(5, '0'),
            }),
        );
}

const slotDetail = 'Slot of the patch';

function slotStringItems(
    doc: SongDocument,
    string: StringAtCursor,
    slots: readonly string[],
): CompletionItem[] {
    return slots.map((slot) =>
        stringItem(doc, string, slot, {
            detail: slotDetail,
            kind: CompletionItemKind.Field,
        }),
    );
}

/** What can go in the string `string` of a song script, or null for tsc's. */
function stringCompletions(
    doc: SongDocument,
    string: StringAtCursor,
    context: SongContext,
): CompletionItem[] | null {
    const { ancestors, value } = string;
    const parent = ancestors.at(-1);
    if (isCueRef(value, parent)) {
        return sceneItems(doc, string, context.scenes);
    }
    if (calls(parent, SCOPE_CALLS)) {
        return slotStringItems(doc, string, context.slots);
    }
    // In a per-slot map: `cue({ slot: 'scene' })`.
    const [object, property] = [ancestors.at(-2), parent];
    if (
        property?.type !== 'Property' ||
        object?.type !== 'ObjectExpression' ||
        !isCueRef(object, ancestors.at(-3))
    ) {
        return null;
    }
    if (property.value === value) {
        return sceneItems(doc, string, context.scenes);
    }
    return property.key === value
        ? slotStringItems(doc, string, context.slots)
        : null;
}

/** The key of a cue's map at `offset`, written so far, or null for no key there. */
function keyAt(
    doc: SongDocument,
    offset: number,
): { object: ShorelineNode; span: SourceSpan } | null {
    const path = nodesAt(parseShoreline(doc.text).program, offset - 1);
    const last = path.at(-1);
    if (last?.type === 'ObjectExpression') {
        const before = doc.text.slice(last.start, offset).trimEnd();
        return isCueRef(last, path.at(-2)) &&
            (before.endsWith('{') || before.endsWith(','))
            ? { object: last, span: { end: offset, start: offset } }
            : null;
    }
    const [object, property] = [path.at(-3), path.at(-2)];
    return last !== undefined &&
        isIdentifier(last) &&
        property?.type === 'Property' &&
        !property.computed &&
        property.key.start === last.start &&
        object?.type === 'ObjectExpression' &&
        isCueRef(object, path.at(-4))
        ? { object, span: { end: last.end, start: last.start } }
        : null;
}

/** The slots of a cue's map at `offset` not keyed already, or null for no key there. */
function keyCompletions(
    doc: SongDocument,
    offset: number,
    slots: readonly string[],
): CompletionItem[] | null {
    const key = keyAt(doc, offset);
    if (key === null || key.object.type !== 'ObjectExpression') {
        return null;
    }
    const keyed = new Set(
        key.object.properties.flatMap((property) =>
            property.type === 'Property' &&
            isIdentifier(property.key) &&
            property.key.end !== key.span.end
                ? [property.key.name]
                : [],
        ),
    );
    const range = rangeFromOffsets(doc.lines, key.span);
    return slots
        .filter((slot) => !keyed.has(slot))
        .map((slot) => ({
            detail: slotDetail,
            kind: CompletionItemKind.Field,
            label: slot,
            textEdit: { newText: propertyKey(slot, "'"), range },
        }));
}

/**
 * Scene names inside a `cue(...)` or `queue(...)` string, as the whole ref
 * or a slot's in a per-slot map, and slot names for that map's keys and for
 * `scope(...)`. Null where these don't go, or before Main told what the
 * patch has, leaving the place to tsc.
 */
export function songCompletions(
    doc: SongDocument,
    context: SongContext | undefined,
    offset: number,
): CompletionList | null {
    if (!context) {
        return null;
    }
    const string = stringAt(parseShoreline(doc.text), offset);
    const items = string
        ? stringCompletions(doc, string, context)
        : keyCompletions(doc, offset, context.slots);
    return items === null ? null : { isIncomplete: false, items };
}
