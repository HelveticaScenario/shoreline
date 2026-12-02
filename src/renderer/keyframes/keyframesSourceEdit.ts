/**
 * Source edits for a `$keyframes` call's keyframe list, found by the offset
 * of its callee. Each entry keeps the shortest form that says what it holds:
 * a bare value, `[value]`, `[value, position]`,
 * `[value, null, curve]` or `[value, position, curve]`. Only literal values
 * are rewritten; a value holding any other expression is reported as
 * skipped.
 */
import {
    isIdentifier,
    isNode,
    parseShoreline,
    type Literal,
    type ParseResult,
    type ShorelineNode,
} from '@shoreline/lang';

import { KEYFRAMES_MODULE_TYPE } from '../../shared/dsl/keyframesPanelTypes';
import {
    type CodeStyle,
    appendArrayElement,
    eolOf,
    fitsOnLine,
    indentAt,
    indentUnit,
} from '../dsl/listEdits';
import {
    type SourceEditResult,
    type TextEdit,
    addConfigProperty,
    appendResult,
    applyTextEdit,
    asTextEdit,
    diffEdit,
    configOf,
    findCallAt,
    findProperty,
    isAssignedProperty,
    isRewritableLiteral,
    removeElement,
} from '../inlinePanel/sourceEdit';
import type { Curve } from './keyframesCurve';
import { formatNumber } from './keyframesModel';

/** `$keyframes`' positional arguments before its config: the list. */
const KEYFRAMES_POSITIONALS = 1;

export type KeyframesSourceOp =
    /** `lane` picks one element of a per-lane value; a shared value moves
     *  every lane. */
    | { kind: 'value'; index: number; lane: number; value: string }
    | { kind: 'position'; index: number; position: string }
    | { kind: 'curve'; index: number; curve: Curve | null }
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

export type KeyframesSourceEditResult = SourceEditResult<'value'>;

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

function nodeText(parsed: ParseResult, node: ShorelineNode): string {
    return parsed.source.slice(node.start, node.end);
}

function isEmptySlot(node: ShorelineNode): boolean {
    return (
        (node.type === 'Literal' &&
            (node as unknown as Literal).value === null) ||
        (isIdentifier(node) && node.name === 'undefined')
    );
}

function readEntry(parsed: ParseResult, node: ShorelineNode): Entry {
    const spacer = 'null';
    if (
        node.type !== 'ArrayExpression' ||
        !Array.isArray(node.elements) ||
        node.elements.length === 0 ||
        !isNode(node.elements[0])
    ) {
        return { curve: null, node, position: null, spacer, value: node };
    }
    const [value, second, third] = node.elements;
    const secondNode = isNode(second) ? second : null;
    const thirdNode = isNode(third) ? third : null;
    const empty = !secondNode || isEmptySlot(secondNode);
    return {
        curve: thirdNode,
        node,
        position: empty ? null : nodeText(parsed, secondNode),
        spacer: secondNode && empty ? nodeText(parsed, secondNode) : spacer,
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
    const v = nodeText(parsed, entry.value);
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

function curveText(curve: Curve): string {
    switch (curve.kind) {
        case 'bend':
            return formatNumber(curve.bend);
        case 'quadratic':
            return `[${formatNumber(curve.length)}, ${formatNumber(curve.angle)}]`;
        case 'cubic':
            return `[${[curve.l1, curve.a1, curve.l2, curve.a2].map(formatNumber).join(', ')}]`;
    }
}

/** A curve the panel may rewrite: literals only, so no cable is lost. */
function isRewritableCurve(node: ShorelineNode): boolean {
    if (node.type === 'ArrayExpression' && Array.isArray(node.elements)) {
        return node.elements.every(
            (e) =>
                isNode(e) &&
                e.type !== 'ArrayExpression' &&
                isRewritableLiteral(e),
        );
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

function locate(source: string, anchor: number, count: number): Located {
    const parsed = parseShoreline(source, { recover: true });
    const call = findCallAt(parsed, anchor, KEYFRAMES_MODULE_TYPE);
    if (!call) {
        return { ok: false, reason: 'stale' };
    }
    const args = Array.isArray(call.arguments) ? call.arguments : [];
    const list = args[0];
    if (!isNode(list) || list.type !== 'ArrayExpression') {
        return { ok: false, reason: 'unsupported' };
    }
    const elements = Array.isArray(list.elements) ? list.elements : [];
    if (elements.some((e) => !isNode(e) || e.type === 'SpreadElement')) {
        return { ok: false, reason: 'unsupported' };
    }
    if (elements.length !== count) {
        return { ok: false, reason: 'stale' };
    }
    return { call, list, ok: true, parsed };
}

function replaceNode(node: ShorelineNode, text: string): TextEdit {
    return { end: node.end, start: node.start, text };
}

function edited(edit: TextEdit | null): KeyframesSourceEditResult {
    return { edit, ok: true, skipped: [] };
}

/** The literal a value op rewrites, or null when it isn't one. */
function valueLiteral(
    value: ShorelineNode,
    lane: number,
): ShorelineNode | null {
    if (value.type === 'ArrayExpression' && Array.isArray(value.elements)) {
        const lanes = value.elements;
        const element = lanes.length > 0 ? lanes[lane % lanes.length] : null;
        return isNode(element) && isRewritableLiteral(element) ? element : null;
    }
    return isRewritableLiteral(value) ? value : null;
}

/** Insert `text` as element `index` of `list`, matching its separators. */
function insertElement(
    source: string,
    parsed: ParseResult,
    list: ShorelineNode,
    index: number,
    text: string,
): TextEdit | null {
    const elements = (Array.isArray(list.elements) ? list.elements : []).filter(
        (e): e is ShorelineNode => isNode(e),
    );
    if (index >= elements.length) {
        const edit = appendArrayElement(parsed, list, text);
        return edit && asTextEdit(edit);
    }
    const at = elements[index].start;
    let separator: string;
    if (elements.length > 1) {
        const prevEnd = elements[0].end;
        const between = source.slice(prevEnd, elements[1].start);
        separator = between.slice(between.indexOf(',') + 1);
    } else {
        const leading = source.slice(list.start + 1, at);
        separator = leading.includes('\n')
            ? `${eolOf(source)}${indentAt(source, at)}`
            : ' ';
    }
    return { end: at, start: at, text: `${text},${separator}` };
}

/**
 * Replace the list with `entries`, one per line when the list spans lines
 * or would not fit on one.
 */
function rewriteList(
    source: string,
    parsed: ParseResult,
    list: ShorelineNode,
    entries: RewriteEntry[],
    layout: CodeStyle,
): KeyframesSourceEditResult {
    const elements = Array.isArray(list.elements) ? list.elements : [];
    const texts = entries.map((e) => {
        if (e.keep === undefined) {
            return e.text;
        }
        const node = elements[e.keep] as ShorelineNode;
        const entry = readEntry(parsed, node);
        return entry.position === null
            ? entryText(
                  parsed,
                  entry,
                  e.position,
                  entry.curve ? nodeText(parsed, entry.curve) : null,
              )
            : nodeText(parsed, node);
    });
    const start = list.start;
    const span = { end: list.end, start };
    const inline = `[${texts.join(', ')}]`;
    if (
        !source.slice(start, list.end).includes('\n') &&
        fitsOnLine(source, { newText: inline, span }, layout)
    ) {
        return edited({ ...span, text: inline });
    }
    const eol = eolOf(source);
    const outer = indentAt(source, start);
    const inner = outer + indentUnit(layout);
    const comma = layout.trailingComma ? ',' : '';
    const text = `[${eol}${texts.map((t) => inner + t).join(`,${eol}`)}${comma}${eol}${outer}]`;
    return edited({ ...span, text });
}

/** Write the config's `wrap`, adding it, or the config, when absent. */
function setWrap(
    parsed: ParseResult,
    call: ShorelineNode,
    wrap: boolean,
    layout: CodeStyle,
): KeyframesSourceEditResult {
    const config = configOf(call, KEYFRAMES_POSITIONALS);
    const prop = config && findProperty(config, 'wrap');
    if (!prop) {
        return appendResult(
            addConfigProperty(
                parsed,
                call,
                KEYFRAMES_POSITIONALS,
                `wrap: ${wrap}`,
                layout,
            ),
        );
    }
    if (!isAssignedProperty(prop)) {
        return { ok: false, reason: 'unsupported' };
    }
    return edited(replaceNode(prop.value as ShorelineNode, String(wrap)));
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
): KeyframesSourceEditResult {
    const loc = locate(source, anchor, count);
    if (!loc.ok) {
        return loc;
    }
    const { call, list, parsed } = loc;
    if (op.kind === 'wrap') {
        return setWrap(parsed, call, op.wrap, layout);
    }
    if (op.kind === 'rewrite') {
        return rewriteList(source, parsed, list, op.entries, layout);
    }
    if (op.kind === 'add') {
        const text =
            op.position === null ? op.value : `[${op.value}, ${op.position}]`;
        const edit = insertElement(source, parsed, list, op.index, text);
        return edit ? edited(edit) : { ok: false, reason: 'unsupported' };
    }
    if (op.kind === 'remove') {
        return edited(removeElement(list, op.index));
    }
    const elements = Array.isArray(list.elements) ? list.elements : [];
    const node = elements[op.index];
    if (!isNode(node)) {
        return { ok: false, reason: 'stale' };
    }
    const entry = readEntry(parsed, node);
    const writtenCurve = entry.curve ? nodeText(parsed, entry.curve) : null;
    // Only the characters that change, and no edit at all when none do.
    const minimal = (edit: TextEdit) =>
        edited(diffEdit(source, applyTextEdit(source, edit)));
    switch (op.kind) {
        case 'value': {
            const literal = valueLiteral(entry.value, op.lane);
            if (!literal) {
                return { edit: null, ok: true, skipped: ['value'] };
            }
            return minimal(replaceNode(literal, op.value));
        }
        case 'position':
            return minimal(
                replaceNode(
                    node,
                    entryText(parsed, entry, op.position, writtenCurve),
                ),
            );
        case 'curve': {
            if (entry.curve && !isRewritableCurve(entry.curve)) {
                return { edit: null, ok: true, skipped: ['value'] };
            }
            const curve = op.curve === null ? null : curveText(op.curve);
            return minimal(
                replaceNode(
                    node,
                    entryText(parsed, entry, entry.position, curve),
                ),
            );
        }
        case 'split': {
            if (entry.value.type === 'ArrayExpression') {
                return edited(null);
            }
            if (!isRewritableLiteral(entry.value)) {
                return { edit: null, ok: true, skipped: ['value'] };
            }
            const v = nodeText(parsed, entry.value);
            const lanes = `[${Array.from({ length: op.lanes }, () => v).join(', ')}]`;
            const text = entry.node === entry.value ? `[${lanes}]` : lanes;
            return edited(replaceNode(entry.value, text));
        }
    }
}
