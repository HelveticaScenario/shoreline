/**
 * Source edits for a `$keyframes` call's keyframe list, found by the offset
 * of its callee. Each entry keeps the shortest form that says what it holds:
 * a bare value, `[value]`, `[value, position]`, `[value, 'step']`,
 * `[value, null, curve]` or `[value, position, curve]`. Only literal values
 * are rewritten; a value holding any other expression is reported as
 * skipped.
 */
import ts from 'typescript';

import { parseDsl } from '../../shared/dsl/ast/parse';
import { KEYFRAMES_MODULE_TYPE } from '../../shared/dsl/keyframesPanelTypes';
import {
    type CodeStyle,
    appendArrayElement,
    eolOf,
    indentAt,
} from '../dsl/listEdits';
import {
    type SourceEditResult,
    type TextEdit,
    appendResult,
    applyTextEdit,
    diffEdit,
    findCallAt,
    isRewritableLiteral,
    removeElement,
} from '../inlinePanel/sourceEdit';
import type { Curve } from './keyframesMath';
import { formatNumber } from './keyframesModel';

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
    | { kind: 'split'; index: number; lanes: number };

export type KeyframesSourceEditResult = SourceEditResult<'value'>;

interface Entry {
    node: ts.Expression;
    value: ts.Expression;
    /** Position literal text, absent for an evenly spaced keyframe. */
    position: string | null;
    /** What stands in the position slot of an evenly spaced keyframe with
     *  a curve: `null` or `undefined`. */
    spacer: string;
    curve: ts.Expression | null;
}

function isStringish(node: ts.Expression | undefined): boolean {
    return (
        node !== undefined &&
        (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
    );
}

function isEmptySlot(node: ts.Expression): boolean {
    return (
        node.kind === ts.SyntaxKind.NullKeyword ||
        (ts.isIdentifier(node) && node.text === 'undefined')
    );
}

function readEntry(sf: ts.SourceFile, node: ts.Expression): Entry {
    const spacer = 'null';
    if (!ts.isArrayLiteralExpression(node) || node.elements.length === 0) {
        return { curve: null, node, position: null, spacer, value: node };
    }
    const [value, second, third] = node.elements;
    if (node.elements.length === 2 && isStringish(second)) {
        return { curve: second, node, position: null, spacer, value };
    }
    const empty = !second || isEmptySlot(second);
    return {
        curve: third ?? null,
        node,
        position: empty ? null : second.getText(sf),
        spacer: second && empty ? second.getText(sf) : spacer,
        value,
    };
}

/** The entry's shortest text holding `position` and `curve`. */
function entryText(
    sf: ts.SourceFile,
    entry: Entry,
    position: string | null,
    curve: string | null,
): string {
    const v = entry.value.getText(sf);
    if (position === null && curve === null) {
        // A bare array would read as a tuple.
        return ts.isArrayLiteralExpression(entry.value) ? `[${v}]` : v;
    }
    if (position === null) {
        return /^['"`]step['"`]$/.test(curve!)
            ? `[${v}, ${curve}]`
            : `[${v}, ${entry.spacer}, ${curve}]`;
    }
    return curve === null
        ? `[${v}, ${position}]`
        : `[${v}, ${position}, ${curve}]`;
}

function quoted(text: string, quote: string): string {
    return `${quote}${text}${quote}`;
}

function curveText(curve: Curve, quote: string): string {
    switch (curve.kind) {
        case 'bend':
            return formatNumber(curve.bend);
        case 'quadratic':
            return `[${formatNumber(curve.x)}, ${formatNumber(curve.y)}]`;
        case 'cubic':
            return `[${[curve.x1, curve.y1, curve.x2, curve.y2].map(formatNumber).join(', ')}]`;
        case 'step':
            return quoted('step', quote);
    }
}

/** A curve the panel may rewrite: literals only, so no cable is lost. */
function isRewritableCurve(node: ts.Expression): boolean {
    if (ts.isArrayLiteralExpression(node)) {
        return node.elements.every(
            (e) => !ts.isArrayLiteralExpression(e) && isRewritableLiteral(e),
        );
    }
    return isRewritableLiteral(node);
}

type Located =
    | {
          ok: true;
          sf: ts.SourceFile;
          call: ts.CallExpression;
          list: ts.ArrayLiteralExpression;
      }
    | { ok: false; reason: 'stale' | 'unsupported' };

function locate(source: string, anchor: number, count: number): Located {
    const sf = parseDsl(source);
    const call = findCallAt(sf, anchor, KEYFRAMES_MODULE_TYPE);
    if (!call) {
        return { ok: false, reason: 'stale' };
    }
    const list = call.arguments[0];
    if (!list || !ts.isArrayLiteralExpression(list)) {
        return { ok: false, reason: 'unsupported' };
    }
    if (list.elements.some((e) => ts.isSpreadElement(e))) {
        return { ok: false, reason: 'unsupported' };
    }
    if (list.elements.length !== count) {
        return { ok: false, reason: 'stale' };
    }
    return { call, list, ok: true, sf };
}

function replaceNode(sf: ts.SourceFile, node: ts.Node, text: string): TextEdit {
    return { end: node.getEnd(), start: node.getStart(sf), text };
}

function edited(edit: TextEdit | null): KeyframesSourceEditResult {
    return { edit, ok: true, skipped: [] };
}

/** The literal a value op rewrites, or null when it isn't one. */
function valueLiteral(
    value: ts.Expression,
    lane: number,
): ts.Expression | null {
    if (ts.isArrayLiteralExpression(value)) {
        const lanes = value.elements;
        const element = lanes.length > 0 ? lanes[lane % lanes.length] : null;
        return element && isRewritableLiteral(element) ? element : null;
    }
    return isRewritableLiteral(value) ? value : null;
}

/** Insert `text` as element `index` of `list`, matching its separators. */
function insertElement(
    source: string,
    sf: ts.SourceFile,
    list: ts.ArrayLiteralExpression,
    index: number,
    text: string,
): TextEdit | null {
    const elements = list.elements;
    if (index >= elements.length) {
        const edit = appendArrayElement(sf, list, text);
        return edit
            ? { end: edit.span.end, start: edit.span.start, text: edit.newText }
            : null;
    }
    const at = elements[index].getStart(sf);
    let separator: string;
    if (elements.length > 1) {
        const prevEnd = elements[0].getEnd();
        const between = source.slice(prevEnd, elements[1].getStart(sf));
        separator = between.slice(between.indexOf(',') + 1);
    } else {
        const leading = source.slice(list.getStart(sf) + 1, at);
        separator = leading.includes('\n')
            ? `${eolOf(source)}${indentAt(source, at)}`
            : ' ';
    }
    return { end: at, start: at, text: `${text},${separator}` };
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
    const { list, sf } = loc;
    if (op.kind === 'add') {
        const text =
            op.position === null ? op.value : `[${op.value}, ${op.position}]`;
        const edit = insertElement(source, sf, list, op.index, text);
        return edit ? edited(edit) : appendResult(null);
    }
    if (op.kind === 'remove') {
        return edited(removeElement(sf, list, op.index));
    }
    const node = list.elements[op.index];
    if (!node) {
        return { ok: false, reason: 'stale' };
    }
    const entry = readEntry(sf, node);
    const writtenCurve = entry.curve?.getText(sf) ?? null;
    switch (op.kind) {
        case 'value': {
            const literal = valueLiteral(entry.value, op.lane);
            if (!literal) {
                return { edit: null, ok: true, skipped: ['value'] };
            }
            const after = applyTextEdit(
                source,
                replaceNode(sf, literal, op.value),
            );
            return edited(diffEdit(source, after));
        }
        case 'position':
            return edited(
                diffEdit(
                    source,
                    applyTextEdit(
                        source,
                        replaceNode(
                            sf,
                            node,
                            entryText(sf, entry, op.position, writtenCurve),
                        ),
                    ),
                ),
            );
        case 'curve': {
            if (entry.curve && !isRewritableCurve(entry.curve)) {
                return { edit: null, ok: true, skipped: ['value'] };
            }
            const quote = isStringish(entry.curve ?? undefined)
                ? source[entry.curve!.getStart(sf)]
                : layout.quote;
            const curve = op.curve === null ? null : curveText(op.curve, quote);
            return edited(
                diffEdit(
                    source,
                    applyTextEdit(
                        source,
                        replaceNode(
                            sf,
                            node,
                            entryText(sf, entry, entry.position, curve),
                        ),
                    ),
                ),
            );
        }
        case 'split': {
            if (ts.isArrayLiteralExpression(entry.value)) {
                return edited(null);
            }
            if (!isRewritableLiteral(entry.value)) {
                return { edit: null, ok: true, skipped: ['value'] };
            }
            const v = entry.value.getText(sf);
            const lanes = `[${Array.from({ length: op.lanes }, () => v).join(', ')}]`;
            const text = entry.node === entry.value ? `[${lanes}]` : lanes;
            return edited(replaceNode(sf, entry.value, text));
        }
    }
}
