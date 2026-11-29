/**
 * Shared pieces of the inline panels' source edits: finding a module call by
 * the offset of its callee, and rewriting literals inside it.
 */
import ts from 'typescript';

import { signedNumericLiteral } from '../../shared/dsl/ast/literals';
import { propertyName } from '../../shared/dsl/ast/names';
import {
    type CodeStyle,
    type ListEdit,
    appendObjectArgument,
    appendObjectProperty,
} from '../dsl/listEdits';

export interface TextEdit {
    /** Half-open [start, end) replacement span. */
    start: number;
    end: number;
    text: string;
}

/** A field's new source literal, given the quote to use for strings. */
export type FieldLiteral = (quote: string) => string;

export type SourceEditResult<Skipped> =
    | { ok: true; edit: TextEdit | null; skipped: Skipped[] }
    /**
     * `stale`: the call no longer matches the panel (moved anchor, a shape
     * or count changed by hand). `unsupported`: the edited value is not a
     * literal the panel can rewrite.
     */
    | { ok: false; reason: 'stale' | 'unsupported' };

/**
 * The call of module `name` whose callee starts at `anchor`: `name` itself,
 * or the method of a `.method(...)` chain, `name` without its `$`.
 */
export function findCallAt(
    sf: ts.SourceFile,
    anchor: number,
    name: string,
): ts.CallExpression | null {
    const method = name.slice(1);
    let found: ts.CallExpression | null = null;
    const visit = (node: ts.Node): void => {
        if (found || anchor < node.getFullStart() || anchor > node.getEnd()) {
            return;
        }
        if (
            ts.isCallExpression(node) &&
            ((ts.isIdentifier(node.expression) &&
                node.expression.text === name &&
                node.expression.getStart(sf) === anchor) ||
                (ts.isPropertyAccessExpression(node.expression) &&
                    node.expression.name.text === method &&
                    node.expression.name.getStart(sf) === anchor))
        ) {
            found = node;
            return;
        }
        ts.forEachChild(node, visit);
    };
    visit(sf);
    return found;
}

export function findProperty(
    obj: ts.ObjectLiteralExpression,
    name: string,
): ts.ObjectLiteralElementLike | null {
    for (const p of obj.properties) {
        if (
            (ts.isPropertyAssignment(p) ||
                ts.isShorthandPropertyAssignment(p)) &&
            propertyName(p) === name
        ) {
            return p;
        }
    }
    return null;
}

export function isRewritableLiteral(node: ts.Expression): boolean {
    return (
        ts.isStringLiteral(node) ||
        ts.isNoSubstitutionTemplateLiteral(node) ||
        signedNumericLiteral(node) !== null
    );
}

export function applyTextEdit(source: string, edit: TextEdit): string {
    return source.slice(0, edit.start) + edit.text + source.slice(edit.end);
}

/** The single edit turning `before` into `after`. */
export function diffEdit(before: string, after: string): TextEdit | null {
    if (before === after) {
        return null;
    }
    let start = 0;
    const maxStart = Math.min(before.length, after.length);
    while (start < maxStart && before[start] === after[start]) {
        start++;
    }
    let endBefore = before.length;
    let endAfter = after.length;
    while (
        endBefore > start &&
        endAfter > start &&
        before[endBefore - 1] === after[endAfter - 1]
    ) {
        endBefore--;
        endAfter--;
    }
    return { end: endBefore, start, text: after.slice(start, endAfter) };
}

/** `edit` in this module's start/end/text shape. */
export function asTextEdit(edit: ListEdit): TextEdit {
    return { end: edit.span.end, start: edit.span.start, text: edit.newText };
}

/** The result of an op that appends to a list: unsupported when the list
 *  has no closing bracket to append before. */
export function appendResult<Skipped>(
    edit: ListEdit | null,
): SourceEditResult<Skipped> {
    return edit
        ? { edit: asTextEdit(edit), ok: true, skipped: [] }
        : { ok: false, reason: 'unsupported' };
}

/**
 * Where a module call's config goes: after its `positionals`, less the one
 * a chain call's receiver fills (`sig.eq({...})`).
 */
function configSlot(call: ts.CallExpression, positionals: number): number {
    return ts.isPropertyAccessExpression(call.expression)
        ? positionals - 1
        : positionals;
}

/** The call's config, when it is an object literal. */
export function configOf(
    call: ts.CallExpression,
    positionals: number,
): ts.ObjectLiteralExpression | null {
    const arg = call.arguments[configSlot(call, positionals)];
    return arg && ts.isObjectLiteralExpression(arg) ? arg : null;
}

/**
 * Add `prop` to the call's config, writing a config when the call has none.
 * Null when the config is not an object literal, or positionals are missing.
 */
export function addConfigProperty(
    sf: ts.SourceFile,
    call: ts.CallExpression,
    positionals: number,
    prop: string,
    layout: CodeStyle,
): ListEdit | null {
    const slot = configSlot(call, positionals);
    if (call.arguments.length === slot) {
        return appendObjectArgument(sf, call, prop, layout);
    }
    const config = configOf(call, positionals);
    return config ? appendObjectProperty(sf, config, prop, layout) : null;
}

/**
 * Removes element `index` with its separator. A middle or first element is
 * cut up to the next element's start, so the next element takes over its
 * position and indentation; the last element is cut from the previous
 * element's end, so a trailing comma stays after the new last element.
 * Removing the only element leaves `[]`.
 */
export function removeElement(
    sf: ts.SourceFile,
    array: ts.ArrayLiteralExpression,
    index: number,
): TextEdit | null {
    const elements = array.elements;
    if (index < 0 || index >= elements.length) {
        return null;
    }
    if (elements.length === 1) {
        return {
            end: array.getEnd() - 1,
            start: array.getStart(sf) + 1,
            text: '',
        };
    }
    if (index < elements.length - 1) {
        return {
            end: elements[index + 1].getStart(sf),
            start: elements[index].getStart(sf),
            text: '',
        };
    }
    return {
        end: elements[index].getEnd(),
        start: elements[index - 1].getEnd(),
        text: '',
    };
}
