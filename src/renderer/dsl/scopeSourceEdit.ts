/**
 * Rewrites, inserts, or removes options (`height`, `timebase`, `triggerSource`)
 * in a `.scope(...)` call's config object from interactive editor controls.
 */
import ts from 'typescript';

import { parseDsl } from '../../shared/dsl/ast/parse';
import { clampScopeHeight } from '../../shared/dsl/scopeConstants';
import {
    type CodeStyle,
    appendObjectArgument,
    appendObjectProperty,
} from './listEdits';
import {
    type TextEdit,
    asTextEdit,
    findCallAt,
    findProperty,
    isRewritableLiteral,
} from '../inlinePanel/sourceEdit';

/**
 * Find the `.scope(...)` call at `anchor` (the start of `scope`, or within
 * one character of it to tolerate V8 column conventions on `.scope`).
 */
function findScopeCallAt(
    sf: ts.SourceFile,
    anchor: number,
): ts.CallExpression | null {
    const exact = findCallAt(sf, anchor, '$scope');
    if (exact) {
        return exact;
    }
    let found: ts.CallExpression | null = null;
    const visit = (node: ts.Node): void => {
        if (
            found ||
            anchor < node.getFullStart() - 1 ||
            anchor > node.getEnd()
        ) {
            return;
        }
        if (
            ts.isCallExpression(node) &&
            ts.isPropertyAccessExpression(node.expression) &&
            node.expression.name.text === 'scope'
        ) {
            const nameStart = node.expression.name.getStart(sf);
            const nameEnd = node.expression.name.getEnd();
            if (anchor >= nameStart - 1 && anchor <= nameEnd) {
                found = node;
                return;
            }
        }
        ts.forEachChild(node, visit);
    };
    visit(sf);
    return found;
}

function isRewritableTriggerSourceLiteral(expr: ts.Expression): boolean {
    if (ts.isNumericLiteral(expr) || ts.isStringLiteral(expr)) {
        return true;
    }
    if (ts.isArrayLiteralExpression(expr) && expr.elements.length === 2) {
        return (
            ts.isNumericLiteral(expr.elements[0]) &&
            ts.isStringLiteral(expr.elements[1])
        );
    }
    return false;
}

function editScopeLiteralProp(
    source: string,
    anchorOffset: number,
    propName: string,
    literal: string,
    layout: CodeStyle,
    canRewrite: (expr: ts.Expression) => boolean = isRewritableLiteral,
): TextEdit | null {
    const sf = parseDsl(source);
    const call = findScopeCallAt(sf, anchorOffset);
    if (!call) {
        return null;
    }

    if (call.arguments.length === 0) {
        const edit = appendObjectArgument(
            sf,
            call,
            `${propName}: ${literal}`,
            layout,
        );
        return edit ? asTextEdit(edit) : null;
    }

    const firstArg = call.arguments[0];
    if (!ts.isObjectLiteralExpression(firstArg)) {
        return null;
    }

    const existing = findProperty(firstArg, propName);
    if (existing) {
        if (
            !ts.isPropertyAssignment(existing) ||
            !canRewrite(existing.initializer)
        ) {
            return null;
        }
        const start = existing.initializer.getStart(sf);
        const end = existing.initializer.getEnd();
        if (source.slice(start, end) === literal) {
            return null;
        }
        return { end, start, text: literal };
    }

    const edit = appendObjectProperty(
        sf,
        firstArg,
        `${propName}: ${literal}`,
        layout,
    );
    return edit ? asTextEdit(edit) : null;
}

function removeScopeProp(
    source: string,
    anchorOffset: number,
    propName: string,
): TextEdit | null {
    const sf = parseDsl(source);
    const call = findScopeCallAt(sf, anchorOffset);
    if (!call || call.arguments.length === 0) {
        return null;
    }
    const firstArg = call.arguments[0];
    if (!ts.isObjectLiteralExpression(firstArg)) {
        return null;
    }
    const props = firstArg.properties;
    const index = props.findIndex(
        (p) => p === findProperty(firstArg, propName),
    );
    if (index < 0) {
        return null;
    }
    // If removing the only property of the only argument, collapse `.scope({ ... })` -> `.scope()`.
    if (props.length === 1 && call.arguments.length === 1) {
        return {
            end: firstArg.getEnd(),
            start: firstArg.getStart(sf),
            text: '',
        };
    }
    if (index < props.length - 1) {
        return {
            end: props[index + 1].getStart(sf),
            start: props[index].getStart(sf),
            text: '',
        };
    }
    return {
        end: props[index].getEnd(),
        start: props[index - 1].getEnd(),
        text: '',
    };
}

/**
 * Compute the text edit setting `height` on the `.scope(...)` call at
 * `anchorOffset`. Returns `null` when the call cannot be located, already has
 * that height, or uses a non-literal config/height expression.
 */
export function editScopeHeight(
    source: string,
    anchorOffset: number,
    height: number,
    layout: CodeStyle,
    minHeight?: number,
    maxHeight?: number,
): TextEdit | null {
    return editScopeLiteralProp(
        source,
        anchorOffset,
        'height',
        String(clampScopeHeight(height, minHeight, maxHeight)),
        layout,
    );
}

function isRewritableTimebaseLiteral(expr: ts.Expression): boolean {
    return isRewritableLiteral(expr) || ts.isStringLiteral(expr);
}

/**
 * Compute the text edit setting `timebase` on `.scope(...)` to a millisecond
 * number or `'beat'` / `'bar'`, or removing it when `value` is `null`
 * (returning to auto-timebase).
 */
export function editScopeTimebase(
    source: string,
    anchorOffset: number,
    value: number | 'beat' | 'bar' | null,
    layout: CodeStyle,
): TextEdit | null {
    if (value === null) {
        return removeScopeProp(source, anchorOffset, 'timebase');
    }
    if (value === 'beat' || value === 'bar') {
        return editScopeLiteralProp(
            source,
            anchorOffset,
            'timebase',
            `'${value}'`,
            layout,
            isRewritableTimebaseLiteral,
        );
    }
    if (!Number.isFinite(value) || value <= 0) {
        return null;
    }
    const rounded = value < 1 ? Number(value.toFixed(1)) : Math.round(value);
    return editScopeLiteralProp(
        source,
        anchorOffset,
        'timebase',
        String(rounded),
        layout,
        isRewritableTimebaseLiteral,
    );
}

function isRewritableNumericExpr(expr: ts.Expression): boolean {
    if (ts.isNumericLiteral(expr)) {
        return true;
    }
    return (
        ts.isPrefixUnaryExpression(expr) &&
        (expr.operator === ts.SyntaxKind.MinusToken ||
            expr.operator === ts.SyntaxKind.PlusToken) &&
        ts.isNumericLiteral(expr.operand)
    );
}

function isRewritableRangeLiteral(expr: ts.Expression): boolean {
    return (
        ts.isArrayLiteralExpression(expr) &&
        expr.elements.length === 2 &&
        isRewritableNumericExpr(expr.elements[0]) &&
        isRewritableNumericExpr(expr.elements[1])
    );
}

function isRewritableTriggerLiteral(expr: ts.Expression): boolean {
    if (
        expr.kind === ts.SyntaxKind.TrueKeyword ||
        expr.kind === ts.SyntaxKind.FalseKeyword ||
        isRewritableNumericExpr(expr)
    ) {
        return true;
    }
    if (ts.isStringLiteral(expr) && expr.text === 'single') {
        return true;
    }
    return (
        ts.isArrayLiteralExpression(expr) &&
        expr.elements.length === 2 &&
        ts.isStringLiteral(expr.elements[0]) &&
        expr.elements[0].text === 'single' &&
        isRewritableNumericExpr(expr.elements[1])
    );
}

function formatRangeNumber(v: number): string {
    if (Object.is(v, -0) || v === 0) {
        return '0';
    }
    const rounded = Math.round(v * 100) / 100;
    return String(rounded);
}

/**
 * Compute the text edit setting `range` on `.scope(...)` to `[min, max]`, or
 * removing it when `range` is `null`.
 */
export function editScopeRange(
    source: string,
    anchorOffset: number,
    range: [number, number] | null,
    layout: CodeStyle,
): TextEdit | null {
    if (range === null) {
        return removeScopeProp(source, anchorOffset, 'range');
    }
    const [lo, hi] = range;
    if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi <= lo) {
        return null;
    }
    return editScopeLiteralProp(
        source,
        anchorOffset,
        'range',
        `[${formatRangeNumber(lo)}, ${formatRangeNumber(hi)}]`,
        layout,
        isRewritableRangeLiteral,
    );
}

export type ScopeTriggerEditValue =
    boolean | number | 'single' | ['single', number];

/**
 * Compute the text edit setting `trigger` on `.scope(...)`:
 * - `true`: continuous trigger (`TRIG` at 0 V)
 * - `number`: continuous trigger at that voltage
 * - `'single'` / `['single', volts]`: single-shot trigger (`SINGLE`)
 * - `false`: returns to `ROLL` (removing `trigger` unless `triggerSource` is
 *   present, in which case `trigger: false` overrides it).
 */
export function editScopeTrigger(
    source: string,
    anchorOffset: number,
    value: ScopeTriggerEditValue,
    layout: CodeStyle,
): TextEdit | null {
    if (value === 'single') {
        return editScopeLiteralProp(
            source,
            anchorOffset,
            'trigger',
            "'single'",
            layout,
            isRewritableTriggerLiteral,
        );
    }
    if (Array.isArray(value)) {
        const volts = value[1];
        if (!Number.isFinite(volts)) {
            return null;
        }
        const literal =
            Math.abs(volts) < 1e-6
                ? "'single'"
                : `['single', ${formatRangeNumber(volts)}]`;
        return editScopeLiteralProp(
            source,
            anchorOffset,
            'trigger',
            literal,
            layout,
            isRewritableTriggerLiteral,
        );
    }
    if (typeof value === 'number') {
        if (!Number.isFinite(value)) {
            return null;
        }
        return editScopeLiteralProp(
            source,
            anchorOffset,
            'trigger',
            formatRangeNumber(value),
            layout,
            isRewritableTriggerLiteral,
        );
    }
    if (value) {
        return editScopeLiteralProp(
            source,
            anchorOffset,
            'trigger',
            'true',
            layout,
            isRewritableTriggerLiteral,
        );
    }
    const sf = parseDsl(source);
    const call = findScopeCallAt(sf, anchorOffset);
    const firstArg = call?.arguments[0];
    const hasTriggerSource =
        firstArg !== undefined &&
        ts.isObjectLiteralExpression(firstArg) &&
        findProperty(firstArg, 'triggerSource') !== null;
    if (hasTriggerSource) {
        return editScopeLiteralProp(
            source,
            anchorOffset,
            'trigger',
            'false',
            layout,
            isRewritableTriggerLiteral,
        );
    }
    return removeScopeProp(source, anchorOffset, 'trigger');
}

/**
 * Compute the text edit setting `triggerSource` on `.scope(...)` to `literal`
 * (e.g. `'L'`, `'R'`, `0`, `[1, 'R']`), or removing it when `literal` is `null`
 * (returning to independent per-trace triggering).
 */
export function editScopeTriggerSource(
    source: string,
    anchorOffset: number,
    literal: string | null,
    layout: CodeStyle,
): TextEdit | null {
    if (literal === null) {
        return removeScopeProp(source, anchorOffset, 'triggerSource');
    }
    return editScopeLiteralProp(
        source,
        anchorOffset,
        'triggerSource',
        literal,
        layout,
        isRewritableTriggerSourceLiteral,
    );
}
