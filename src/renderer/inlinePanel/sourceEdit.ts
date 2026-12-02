/**
 * Shared pieces of the inline panels' source edits: finding a module call by
 * the offset of its callee, and rewriting literals inside it.
 */
import {
    isIdentifier,
    isNode,
    propertyName,
    signedNumericLiteral,
    stringLiteral,
    walkAst,
    type ParseResult,
    type ShorelineNode,
} from '@shoreline/lang';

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
    parsed: ParseResult,
    anchor: number,
    name: string,
): ShorelineNode | null {
    const method = name.slice(1);
    let found: ShorelineNode | null = null;
    walkAst(parsed.program, (node) => {
        if (found || anchor < node.start || anchor > node.end) {
            return false;
        }
        if (node.type === 'CallExpression' && isNode(node.callee)) {
            const callee = node.callee;
            const directMatch =
                isIdentifier(callee) &&
                callee.name === name &&
                callee.start === anchor;
            const memberMatch =
                callee.type === 'MemberExpression' &&
                callee.computed === false &&
                isIdentifier(callee.property) &&
                callee.property.name === method &&
                callee.property.start === anchor;
            if (directMatch || memberMatch) {
                found = node;
                return false;
            }
        }
    });
    return found;
}

export function findProperty(
    obj: ShorelineNode,
    name: string,
): ShorelineNode | null {
    if (!Array.isArray(obj.properties)) {
        return null;
    }
    for (const p of obj.properties) {
        if (
            isNode(p) &&
            p.type === 'Property' &&
            p.kind === 'init' &&
            p.method !== true &&
            propertyName(p) === name
        ) {
            return p;
        }
    }
    return null;
}

/** True when `prop` is a non-shorthand `key: value` object property. */
export function isAssignedProperty(prop: ShorelineNode): boolean {
    return (
        prop.type === 'Property' &&
        prop.kind === 'init' &&
        prop.method !== true &&
        prop.shorthand !== true &&
        isNode(prop.value)
    );
}

export function isRewritableLiteral(node: ShorelineNode): boolean {
    return (
        stringLiteral(node, true) !== null ||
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
function configSlot(call: ShorelineNode, positionals: number): number {
    return isNode(call.callee) && call.callee.type === 'MemberExpression'
        ? positionals - 1
        : positionals;
}

/** The call's config, when it is an object literal. */
export function configOf(
    call: ShorelineNode,
    positionals: number,
): ShorelineNode | null {
    const args = Array.isArray(call.arguments) ? call.arguments : [];
    const arg = args[configSlot(call, positionals)];
    return isNode(arg) && arg.type === 'ObjectExpression' ? arg : null;
}

/**
 * Add `prop` to the call's config, writing a config when the call has none.
 * Null when the config is not an object literal, or positionals are missing.
 */
export function addConfigProperty(
    parsed: ParseResult,
    call: ShorelineNode,
    positionals: number,
    prop: string,
    layout: CodeStyle,
): ListEdit | null {
    const slot = configSlot(call, positionals);
    const args = Array.isArray(call.arguments) ? call.arguments : [];
    if (args.length === slot) {
        return appendObjectArgument(parsed, call, prop, layout);
    }
    const config = configOf(call, positionals);
    return config ? appendObjectProperty(parsed, config, prop, layout) : null;
}

/**
 * Removes element `index` with its separator. A middle or first element is
 * cut up to the next element's start, so the next element takes over its
 * position and indentation; the last element is cut from the previous
 * element's end, so a trailing comma stays after the new last element.
 * Removing the only element leaves `[]`.
 */
export function removeElement(
    array: ShorelineNode,
    index: number,
): TextEdit | null {
    const elements = Array.isArray(array.elements) ? array.elements : [];
    if (index < 0 || index >= elements.length) {
        return null;
    }
    if (elements.length === 1) {
        return {
            end: array.end - 1,
            start: array.start + 1,
            text: '',
        };
    }
    const current = elements[index];
    if (!isNode(current)) {
        return null;
    }
    if (index < elements.length - 1) {
        const next = elements[index + 1];
        if (!isNode(next)) {
            return null;
        }
        return {
            end: next.start,
            start: current.start,
            text: '',
        };
    }
    const prev = elements[index - 1];
    if (!isNode(prev)) {
        return null;
    }
    return {
        end: current.end,
        start: prev.end,
        text: '',
    };
}
