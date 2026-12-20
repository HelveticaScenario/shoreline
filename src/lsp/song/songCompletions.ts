import {
    CompletionItemKind,
    MarkupKind,
    type CompletionItem,
    type CompletionList,
} from 'vscode-languageserver-protocol';
import {
    dotMember,
    isIdentifier,
    nodesAt,
    parseShoreline,
    propertyKey,
    propertyName,
    stringAt,
    type ShorelineNode,
    type SourceSpan,
    type StringAtCursor,
} from '@shoreline/lang';
import { formatTime } from '../../shared/historyFormat';
import { rangeFromOffsets } from '../lspHelpers';
import type { SongContext, SongNode, SongScene } from '../protocol';
import { stringItem } from '../stringCompletions';
import type { SongDocument } from './songDocuments';

/** The song API calls whose first argument names a scene or a node. */
const CUE_CALLS: ReadonlySet<string> = new Set(['cue', 'queue']);
const SCOPE_CALLS: ReadonlySet<string> = new Set(['scope']);
/** The `midi` functions whose options name an input. */
const MIDI_CALLS: ReadonlySet<string> = new Set(['note', 'cc']);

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

/** Whether `call` is `midi.note(...)` or `midi.cc(...)` with `options` as its options. */
function isMidiOptions(
    options: ShorelineNode | undefined,
    call: ShorelineNode | undefined,
): boolean {
    if (call?.type !== 'CallExpression' || call.arguments[1] !== options) {
        return false;
    }
    const member = dotMember(call.callee);
    return (
        member !== null &&
        MIDI_CALLS.has(member.name) &&
        isIdentifier(member.object) &&
        member.object.name === 'midi'
    );
}

/** The MIDI inputs, for the `device` string of a `midi` function's options. */
function deviceItems(
    doc: SongDocument,
    string: StringAtCursor,
    inputs: readonly string[],
): CompletionItem[] {
    return inputs.map((name, index) =>
        stringItem(doc, string, name, {
            detail: `MIDI input #${index}`,
            kind: CompletionItemKind.Value,
            sortText: String(index).padStart(3, '0'),
        }),
    );
}

const changesOf = (summary: SongNode['summary']) =>
    typeof summary === 'string' ? summary : summary.join(' · ');

/** What a scene's completion shows: its time, then what its node changed. */
function sceneDocs({ nodeId, summary, ts }: SongScene): string {
    return `${formatTime(ts)} · ${changesOf(summary)}\n\nNode \`${nodeId}\``;
}

/** What a node's completion shows: its labels, then its time and what it changed. */
function nodeDocs({ labels, summary, ts }: SongNode): string {
    const changes = `${formatTime(ts)} · ${changesOf(summary)}`;
    return labels.length > 0 ? `${labels.join(', ')}\n\n${changes}` : changes;
}

/**
 * What a cue can name: the scenes by name, then the history's nodes by id,
 * newest first, each shown by its first label or what it changed.
 */
function refItems(
    doc: SongDocument,
    string: StringAtCursor,
    { nodes, scenes }: SongContext,
): CompletionItem[] {
    const sceneItems = [...scenes]
        .sort((a, b) => byName.compare(a.name, b.name))
        .map((scene, index) =>
            stringItem(doc, string, scene.name, {
                detail: `Scene · ${formatTime(scene.ts)}`,
                documentation: {
                    kind: MarkupKind.Markdown,
                    value: sceneDocs(scene),
                },
                kind: CompletionItemKind.Value,
                sortText: `0${String(index).padStart(5, '0')}`,
            }),
        );
    const nodeItems = [...nodes]
        .sort((a, b) => b.ts - a.ts)
        .map((node, index) =>
            stringItem(doc, string, node.id, {
                detail: `${node.labels[0] ?? changesOf(node.summary)} · ${formatTime(node.ts)}`,
                documentation: {
                    kind: MarkupKind.Markdown,
                    value: nodeDocs(node),
                },
                kind: CompletionItemKind.Reference,
                sortText: `1${String(index).padStart(5, '0')}`,
            }),
        );
    return [...sceneItems, ...nodeItems];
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
    context: SongContext | undefined,
    inputs: readonly string[],
): CompletionItem[] | null {
    const { ancestors, value } = string;
    const parent = ancestors.at(-1);
    if (
        parent?.type === 'Property' &&
        parent.value === value &&
        propertyName(parent) === 'device' &&
        isMidiOptions(ancestors.at(-2), ancestors.at(-3))
    ) {
        return deviceItems(doc, string, inputs);
    }
    if (!context) {
        return null;
    }
    if (isCueRef(value, parent)) {
        return refItems(doc, string, context);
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
        return refItems(doc, string, context);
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
 * Scene names, then node ids, inside a `cue(...)` or `queue(...)` string,
 * as the whole ref or a slot's in a per-slot map, slot names for that map's keys and for
 * `scope(...)`, and the MIDI `inputs` in a `midi.note`'s or `midi.cc`'s
 * `device`. Null where these don't go, or, for scenes and slots, before
 * Main told what the patch has, leaving the place to tsc.
 */
export function songCompletions(
    doc: SongDocument,
    context: SongContext | undefined,
    inputs: readonly string[],
    offset: number,
): CompletionList | null {
    const string = stringAt(parseShoreline(doc.text), offset);
    const items = string
        ? stringCompletions(doc, string, context, inputs)
        : context
          ? keyCompletions(doc, offset, context.slots)
          : null;
    return items === null ? null : { isIncomplete: false, items };
}
