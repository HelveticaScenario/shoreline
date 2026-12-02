/**
 * Rewrites, inserts, or removes options (`height`, `timebase`, `range`,
 * `trigger`, `triggerSource`) in a `.scope(...)` call's config object from
 * interactive editor controls.
 */
import ts from 'typescript';

import { parseDsl } from '../../shared/dsl/ast/parse';
import { clampScopeHeight } from '../../shared/dsl/scopeConstants';
import {
    type CodeStyle,
    appendObjectArgument,
    appendObjectProperty,
    callParens,
} from './listEdits';
import {
    type TextEdit,
    applyTextEdit,
    asTextEdit,
    diffEdit,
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

function isSimpleString(
    expr: ts.Expression,
): expr is ts.StringLiteral | ts.NoSubstitutionTemplateLiteral {
    return ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr);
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

function isRewritableTimebaseLiteral(expr: ts.Expression): boolean {
    return isRewritableLiteral(expr) || isSimpleString(expr);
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
    if (isSimpleString(expr) && expr.text === 'single') {
        return true;
    }
    return (
        ts.isArrayLiteralExpression(expr) &&
        expr.elements.length === 2 &&
        isSimpleString(expr.elements[0]) &&
        expr.elements[0].text === 'single' &&
        isRewritableNumericExpr(expr.elements[1])
    );
}

function isRewritableTriggerSourceLiteral(expr: ts.Expression): boolean {
    if (ts.isNumericLiteral(expr) || isSimpleString(expr)) {
        return true;
    }
    if (ts.isArrayLiteralExpression(expr) && expr.elements.length === 2) {
        return (
            ts.isNumericLiteral(expr.elements[0]) &&
            isSimpleString(expr.elements[1])
        );
    }
    return false;
}

function hasComment(text: string): boolean {
    return text.includes('//') || text.includes('/*');
}

function editScopeLiteralPropInCall(
    sf: ts.SourceFile,
    call: ts.CallExpression,
    propName: string,
    literal: string,
    layout: CodeStyle,
    canRewrite: (expr: ts.Expression) => boolean = isRewritableLiteral,
): TextEdit | null {
    const source = sf.text;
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
    return call
        ? editScopeLiteralPropInCall(
              sf,
              call,
              propName,
              literal,
              layout,
              canRewrite,
          )
        : null;
}

/**
 * Remove a rewritable literal property from `.scope({ ... })` without
 * disturbing comments, trailing-comma syntax, or non-literal/shorthand props.
 */
function removeScopePropInCall(
    sf: ts.SourceFile,
    call: ts.CallExpression,
    propName: string,
    canRewrite: (expr: ts.Expression) => boolean,
): TextEdit | null {
    if (call.arguments.length === 0) {
        return null;
    }
    const firstArg = call.arguments[0];
    if (!ts.isObjectLiteralExpression(firstArg)) {
        return null;
    }
    const prop = findProperty(firstArg, propName);
    if (
        !prop ||
        !ts.isPropertyAssignment(prop) ||
        !canRewrite(prop.initializer)
    ) {
        return null;
    }
    const props = firstArg.properties;
    const index = props.indexOf(prop);
    if (index < 0) {
        return null;
    }
    const source = sf.text;
    const propStart = prop.getStart(sf);
    const propEnd = prop.getEnd();

    // Removing the sole property of the sole argument: collapse `.scope({ ... })`
    // to `.scope()` (covering any trailing comma inside parens) unless comments
    // live around the property.
    if (props.length === 1 && call.arguments.length === 1) {
        const parens = callParens(call, sf);
        if (!parens) {
            return null;
        }
        const before = source.slice(parens.open, propStart);
        const after = source.slice(propEnd, parens.close);
        if (!hasComment(before) && !hasComment(after)) {
            return { end: parens.close, start: parens.open, text: '' };
        }
        let end = propEnd;
        while (end < firstArg.getEnd() && /[ \t]/.test(source[end])) {
            end++;
        }
        if (source[end] === ',') {
            end++;
        }
        return { end, start: propStart, text: '' };
    }

    if (index < props.length - 1) {
        const nextStart = props[index + 1].getStart(sf);
        const between = source.slice(propEnd, nextStart);
        if (!hasComment(between)) {
            return { end: nextStart, start: propStart, text: '' };
        }
        // Preserve leading comment on the next property (and any trailing comment
        // on this line after the comma): delete only `prop` + its separator comma.
        let end = propEnd;
        while (end < nextStart && /[ \t]/.test(source[end])) {
            end++;
        }
        if (source[end] === ',') {
            end++;
        }
        while (end < nextStart && /[ \t]/.test(source[end])) {
            end++;
        }
        if (source[end] === '\n') {
            end++;
        } else if (source[end] === '\r' && source[end + 1] === '\n') {
            end += 2;
        }
        return { end, start: propStart, text: '' };
    }

    const prevEnd = props[index - 1].getEnd();
    const between = source.slice(prevEnd, propStart);
    if (!hasComment(between)) {
        return { end: propEnd, start: prevEnd, text: '' };
    }
    // Preserve trailing comment on the preceding property by deleting only this
    // property (including its leading indentation on its own line and optional comma).
    let start = propStart;
    while (start > prevEnd && /[ \t]/.test(source[start - 1])) {
        start--;
    }
    let end = propEnd;
    while (end < firstArg.getEnd() && /[ \t]/.test(source[end])) {
        end++;
    }
    if (source[end] === ',') {
        end++;
    }
    if (source[end] === '\n') {
        end++;
    } else if (source[end] === '\r' && source[end + 1] === '\n') {
        end += 2;
    }
    return { end, start, text: '' };
}

function removeScopeProp(
    source: string,
    anchorOffset: number,
    propName: string,
    canRewrite: (expr: ts.Expression) => boolean,
): TextEdit | null {
    const sf = parseDsl(source);
    const call = findScopeCallAt(sf, anchorOffset);
    return call ? removeScopePropInCall(sf, call, propName, canRewrite) : null;
}

function formatScopeNumber(v: number): string {
    if (Object.is(v, -0) || v === 0) {
        return '0';
    }
    const rounded = Math.round(v * 100) / 100;
    return String(rounded);
}

export type ScopeTimebaseLiteral = number | 'beat' | 'bar';

export type ScopeTriggerEditValue =
    boolean | number | 'single' | ['single', number];

export interface ScopeConfigPatch {
    timebase?: ScopeTimebaseLiteral;
    range?: [number, number];
    trigger?: ScopeTriggerEditValue;
    triggerSource?: string | null;
}

function quoteString(text: string, layout: CodeStyle): string {
    return `${layout.quote}${text}${layout.quote}`;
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
        isRewritableNumericExpr,
    );
}

/**
 * Compute the text edit setting `timebase` on `.scope(...)` to a positive
 * integer millisecond number or `'beat'` / `'bar'`.
 */
export function editScopeTimebase(
    source: string,
    anchorOffset: number,
    value: ScopeTimebaseLiteral,
    layout: CodeStyle,
): TextEdit | null {
    if (value === 'beat' || value === 'bar') {
        return editScopeLiteralProp(
            source,
            anchorOffset,
            'timebase',
            quoteString(value, layout),
            layout,
            isRewritableTimebaseLiteral,
        );
    }
    if (!Number.isFinite(value) || value <= 0) {
        return null;
    }
    const rounded = Math.max(1, Math.round(value));
    return editScopeLiteralProp(
        source,
        anchorOffset,
        'timebase',
        String(rounded),
        layout,
        isRewritableTimebaseLiteral,
    );
}

/**
 * Compute the text edit setting `range` on `.scope(...)` to `[min, max]`.
 */
export function editScopeRange(
    source: string,
    anchorOffset: number,
    range: [number, number],
    layout: CodeStyle,
): TextEdit | null {
    const [lo, hi] = range;
    if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi <= lo) {
        return null;
    }
    return editScopeLiteralProp(
        source,
        anchorOffset,
        'range',
        `[${formatScopeNumber(lo)}, ${formatScopeNumber(hi)}]`,
        layout,
        isRewritableRangeLiteral,
    );
}

function formatTriggerLiteral(
    value: Exclude<ScopeTriggerEditValue, false>,
    layout: CodeStyle,
): string | null {
    const single = quoteString('single', layout);
    if (value === 'single') {
        return single;
    }
    if (Array.isArray(value)) {
        const volts = value[1];
        if (!Number.isFinite(volts)) {
            return null;
        }
        return Math.abs(volts) < 1e-6
            ? single
            : `[${single}, ${formatScopeNumber(volts)}]`;
    }
    if (typeof value === 'number') {
        return Number.isFinite(value) ? formatScopeNumber(value) : null;
    }
    return 'true';
}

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
    if (value !== false) {
        const literal = formatTriggerLiteral(value, layout);
        if (literal === null) {
            return null;
        }
        return editScopeLiteralProp(
            source,
            anchorOffset,
            'trigger',
            literal,
            layout,
            isRewritableTriggerLiteral,
        );
    }
    const sf = parseDsl(source);
    const call = findScopeCallAt(sf, anchorOffset);
    if (!call) {
        return null;
    }
    const firstArg = call.arguments[0];
    const hasTriggerSource =
        firstArg !== undefined &&
        ts.isObjectLiteralExpression(firstArg) &&
        findProperty(firstArg, 'triggerSource') !== null;
    if (hasTriggerSource) {
        return editScopeLiteralPropInCall(
            sf,
            call,
            'trigger',
            'false',
            layout,
            isRewritableTriggerLiteral,
        );
    }
    return removeScopePropInCall(
        sf,
        call,
        'trigger',
        isRewritableTriggerLiteral,
    );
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
        return removeScopeProp(
            source,
            anchorOffset,
            'triggerSource',
            isRewritableTriggerSourceLiteral,
        );
    }
    const formatted =
        layout.quote === "'" ? literal : literal.replace(/'/g, layout.quote);
    return editScopeLiteralProp(
        source,
        anchorOffset,
        'triggerSource',
        formatted,
        layout,
        isRewritableTriggerSourceLiteral,
    );
}

/**
 * Apply a multi-property `ScopeConfigPatch` as a single minimal `TextEdit`,
 * processing removals (`triggerSource: null`, `trigger: false`) before
 * updates/additions so lines don't needlessly expand past `printWidth` and
 * `trigger: false` sees the post-removal `triggerSource` state.
 */
export function editScopeConfig(
    source: string,
    anchorOffset: number,
    patch: ScopeConfigPatch,
    layout: CodeStyle,
): TextEdit | null {
    let cur = source;
    const step = (edit: TextEdit | null): void => {
        if (edit) {
            cur = applyTextEdit(cur, edit);
        }
    };

    // Removals first
    if (patch.triggerSource === null) {
        step(editScopeTriggerSource(cur, anchorOffset, null, layout));
    }
    if (patch.trigger === false) {
        step(editScopeTrigger(cur, anchorOffset, false, layout));
    }

    // Updates / additions second
    if (patch.timebase !== undefined) {
        step(editScopeTimebase(cur, anchorOffset, patch.timebase, layout));
    }
    if (patch.range !== undefined) {
        step(editScopeRange(cur, anchorOffset, patch.range, layout));
    }
    if (patch.trigger !== undefined && patch.trigger !== false) {
        step(editScopeTrigger(cur, anchorOffset, patch.trigger, layout));
    }
    if (patch.triggerSource !== undefined && patch.triggerSource !== null) {
        step(
            editScopeTriggerSource(
                cur,
                anchorOffset,
                patch.triggerSource,
                layout,
            ),
        );
    }

    return diffEdit(source, cur);
}
