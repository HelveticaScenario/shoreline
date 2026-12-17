/**
 * Source edits for a `$keyframes` call's keyframe list, found by the offset
 * of its callee. Each entry keeps the shortest form that says what it holds:
 * a bare value, `[value]`, `[value, position]`,
 * `[value, null, curve]` or `[value, position, curve]`. Only literal values
 * are rewritten; a value holding any other expression is reported as
 * skipped.
 */
import { isIdentifier, outerRange, type ShorelineNode } from '../ast';
import { callArguments, isRewritableLiteral } from '../astLiterals';
import type { PatchDialect } from '../dialect';
import type { ParseResult } from '../parser';
import { spanOf, type SourceSpan } from '../spans';
import { applyEdit, diffEdit, type SourceEdit } from '../textEdit';
import { KEYFRAMES_MODULE_TYPE } from '../../shared/dsl/keyframesPanelTypes';
import { addConfigProperty, configOf, locateCall } from './callEdits';
import { insertArrayElement, rewriteArray, type CodeStyle } from './listEdits';
import {
    assignedValue,
    elementsOf,
    findProperty,
    outerText,
    removeElement,
} from './nodeLists';
import { edited, type SourceEditResult } from './panelEdit';

/** `$keyframes`' positional arguments before its config: the list. */
const KEYFRAMES_POSITIONALS = 1;

export type KeyframesSourceOp =
    /** A value that is not a literal, which no op writes. */
    | { kind: 'value'; index: number; lane: number }
    | { kind: 'position'; index: number; position: string }
    /** The numbers a curve is written as; null for a straight segment. */
    | { kind: 'curve'; index: number; numbers: string[] | null }
    /** Insert before keyframe `index`; a null position writes a bare value. */
    | { kind: 'add'; index: number; value: string; position: string | null }
    | { kind: 'remove'; index: number }
    /** Turn a shared value into one copy per lane. */
    | { kind: 'split'; index: number; lanes: number }
    /** The whole list anew: earlier keyframes kept by index, a position
     *  written into those that had none, and new keyframes as text. */
    | { kind: 'rewrite'; entries: RewriteEntry[] }
    /** The config's `wrap`, which defaults to true. */
    | { kind: 'wrap'; wrap: boolean };

export type RewriteEntry =
    { keep: number; position: string } | { keep?: undefined; text: string };

/** One number of a keyframe, and the op that writes it in any other form. */
export interface KeyframeLiteral {
    key: string;
    op: Extract<KeyframesSourceOp, { kind: 'value' | 'position' | 'curve' }>;
    /** Which number of the curve this is, and of how many. */
    part: number;
    parts: number;
}

/** What stands in each slot of a keyframe: a value, or `[value, position, curve]`. */
interface KeyframeSlots {
    value?: ShorelineNode | null;
    position?: ShorelineNode | null;
    curve?: ShorelineNode | null;
}

interface Entry {
    node: ShorelineNode;
    value: ShorelineNode;
    /** Position literal text, absent for an evenly spaced keyframe. */
    position: string | null;
    /** What stands in the position slot of an evenly spaced keyframe with
     *  a curve: `null` or `undefined`. */
    spacer: string;
    curve: ShorelineNode | null;
}

function keyframeSlots(keyframe: ShorelineNode): KeyframeSlots {
    if (keyframe.type !== 'ArrayExpression') {
        return { value: keyframe };
    }
    const [value, position, curve] = elementsOf(keyframe);
    return { curve, position, value };
}

function isEmptySlot(node: ShorelineNode): boolean {
    return (
        (node.type === 'Literal' && node.value === null) ||
        (isIdentifier(node) && node.name === 'undefined')
    );
}

function readEntry(parsed: ParseResult, node: ShorelineNode): Entry {
    const spacer = 'null';
    const { curve, position, value } = keyframeSlots(node);
    if (!value) {
        return { curve: null, node, position: null, spacer, value: node };
    }
    const empty = !position || isEmptySlot(position);
    return {
        curve: curve ?? null,
        node,
        position: empty ? null : outerText(parsed.source, position),
        spacer: position && empty ? outerText(parsed.source, position) : spacer,
        value,
    };
}

/** The entry's shortest text holding `position` and `curve`. */
function entryText(
    parsed: ParseResult,
    entry: Entry,
    position: string | null,
    curve: string | null,
): string {
    const v = outerText(parsed.source, entry.value);
    if (position === null && curve === null) {
        // Only a literal number or note stands bare: any other expression
        // may hold an array, which would read as a tuple.
        return isRewritableLiteral(entry.value) ? v : `[${v}]`;
    }
    if (position === null) {
        return `[${v}, ${entry.spacer}, ${curve}]`;
    }
    return curve === null
        ? `[${v}, ${position}]`
        : `[${v}, ${position}, ${curve}]`;
}

/** A curve the panel may rewrite: literals only, so no cable is lost. */
function isRewritableCurve(node: ShorelineNode): boolean {
    if (node.type === 'ArrayExpression') {
        return elementsOf(node).every((e) => e && isRewritableLiteral(e));
    }
    return isRewritableLiteral(node);
}

type Located =
    | {
          ok: true;
          parsed: ParseResult;
          call: ShorelineNode;
          list: ShorelineNode;
      }
    | { ok: false; reason: 'stale' | 'unsupported' };

/** Find the call and its list, which must hold `count` keyframes. */
function locate(
    source: string,
    anchor: number,
    count: number,
    dialect?: PatchDialect,
): Located {
    const found = locateCall(source, anchor, KEYFRAMES_MODULE_TYPE, dialect);
    if (!found.ok) {
        return found;
    }
    const { call, parsed } = found;
    const list = callArguments(call).at(0);
    if (list?.type !== 'ArrayExpression') {
        return { ok: false, reason: 'unsupported' };
    }
    const elements = elementsOf(list);
    if (elements.some((e) => !e || e.type === 'SpreadElement')) {
        return { ok: false, reason: 'unsupported' };
    }
    if (elements.length !== count) {
        return { ok: false, reason: 'stale' };
    }
    return { call, list, ok: true, parsed };
}

/** The node of `keyframe` that holds the number, if it has one. */
function holder(
    keyframe: ShorelineNode,
    { op, part, parts }: KeyframeLiteral,
): ShorelineNode | null | undefined {
    const { curve, position, value } = keyframeSlots(keyframe);
    const listOf = (node: ShorelineNode | null | undefined) =>
        node?.type === 'ArrayExpression' ? elementsOf(node) : null;
    switch (op.kind) {
        case 'value': {
            // Lanes past a list go round it again.
            const lanes = listOf(value) ?? [value];
            return lanes[op.lane % lanes.length];
        }
        case 'position':
            return position;
        case 'curve': {
            if (parts === 1) {
                return curve;
            }
            const numbers = listOf(curve);
            return numbers?.length === parts ? numbers[part] : null;
        }
    }
}

/**
 * Where the `$keyframes` call at `anchor` holds each of `literals`, in a list
 * of `count` keyframes.
 */
export function keyframeLiteralSpans(
    source: string,
    anchor: number,
    count: number,
    literals: readonly KeyframeLiteral[],
    dialect?: PatchDialect,
): Map<string, SourceSpan> {
    const spans = new Map<string, SourceSpan>();
    const found = locate(source, anchor, count, dialect);
    const keyframes = found.ok ? elementsOf(found.list) : [];
    for (const literal of literals) {
        const keyframe = keyframes[literal.op.index];
        const node = keyframe && holder(keyframe, literal);
        if (node && isRewritableLiteral(node)) {
            spans.set(literal.key, spanOf(node));
        }
    }
    return spans;
}

/** Replace `node` and any parentheses around it. */
function replaceNode(node: ShorelineNode, text: string): SourceEdit {
    return { ...outerRange(node), text };
}

/** Replace the list with `entries`. */
function rewriteList(
    parsed: ParseResult,
    list: ShorelineNode,
    entries: RewriteEntry[],
    layout: CodeStyle,
): SourceEditResult {
    const elements = elementsOf(list);
    const texts = entries.map((e) => {
        if (e.keep === undefined) {
            return e.text;
        }
        const node = elements[e.keep]!;
        const entry = readEntry(parsed, node);
        return entry.position === null
            ? entryText(
                  parsed,
                  entry,
                  e.position,
                  entry.curve ? outerText(parsed.source, entry.curve) : null,
              )
            : outerText(parsed.source, node);
    });
    return edited(rewriteArray(parsed.source, list, texts, layout));
}

/** Write the config's `wrap`, adding it, or the config, when absent. */
function setWrap(
    parsed: ParseResult,
    call: ShorelineNode,
    wrap: boolean,
    layout: CodeStyle,
): SourceEditResult {
    const config = configOf(call, KEYFRAMES_POSITIONALS);
    const prop = config && findProperty(config, 'wrap');
    if (!prop) {
        return edited(
            addConfigProperty(
                parsed,
                call,
                KEYFRAMES_POSITIONALS,
                `wrap: ${wrap}`,
                layout,
            ),
        );
    }
    const value = assignedValue(prop);
    return edited(value && replaceNode(value, String(wrap)));
}

/**
 * Compute the edit for `op` on the keyframe list of the `$keyframes` call
 * anchored at `anchor`, which the panel expects to hold `count` keyframes.
 * A list of another length means the code diverged by hand and indices are
 * unsafe.
 */
export function computeKeyframesSourceEdit(
    source: string,
    anchor: number,
    count: number,
    op: KeyframesSourceOp,
    layout: CodeStyle,
    dialect?: PatchDialect,
): SourceEditResult {
    const loc = locate(source, anchor, count, dialect);
    if (!loc.ok) {
        return loc;
    }
    const { call, list, parsed } = loc;
    if (op.kind === 'wrap') {
        return setWrap(parsed, call, op.wrap, layout);
    }
    if (op.kind === 'rewrite') {
        return rewriteList(parsed, list, op.entries, layout);
    }
    if (op.kind === 'add') {
        const text =
            op.position === null ? op.value : `[${op.value}, ${op.position}]`;
        return edited(insertArrayElement(parsed, list, op.index, text));
    }
    if (op.kind === 'remove') {
        return edited(removeElement(source, list, op.index));
    }
    const node = elementsOf(list)[op.index];
    if (!node) {
        return { ok: false, reason: 'stale' };
    }
    const entry = readEntry(parsed, node);
    const writtenCurve = entry.curve
        ? outerText(parsed.source, entry.curve)
        : null;
    // Only the characters that change, and no edit at all when none do.
    const minimal = (edit: SourceEdit): SourceEditResult => ({
        edit: diffEdit(source, applyEdit(source, edit)),
        ok: true,
    });
    switch (op.kind) {
        case 'value':
            return { ok: false, reason: 'skipped' };
        case 'position':
            return minimal(
                replaceNode(
                    node,
                    entryText(parsed, entry, op.position, writtenCurve),
                ),
            );
        case 'curve': {
            if (entry.curve && !isRewritableCurve(entry.curve)) {
                return { ok: false, reason: 'skipped' };
            }
            const { numbers } = op;
            const curve =
                numbers && numbers.length > 1
                    ? `[${numbers.join(', ')}]`
                    : (numbers?.[0] ?? null);
            return minimal(
                replaceNode(
                    node,
                    entryText(parsed, entry, entry.position, curve),
                ),
            );
        }
        case 'split': {
            if (entry.value.type === 'ArrayExpression') {
                return { edit: null, ok: true };
            }
            if (!isRewritableLiteral(entry.value)) {
                return { ok: false, reason: 'skipped' };
            }
            const v = outerText(parsed.source, entry.value);
            const lanes = `[${Array.from({ length: op.lanes }, () => v).join(', ')}]`;
            const text = entry.node === entry.value ? `[${lanes}]` : lanes;
            return edited(replaceNode(entry.value, text));
        }
    }
}
