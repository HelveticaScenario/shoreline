/**
 * The bracketed, comma-separated lists of the tree: an object literal's
 * properties, an array's elements and a call's arguments.
 */
import {
    isNode,
    outerRange,
    type Property,
    type ShorelineNode,
    type SourceSpan,
} from '../ast';
import { callArguments } from '../astLiterals';
import { propertyName, unwrapAssertions } from '../nodeQueries';
import type { SourceEdit } from '../textEdit';
import { COMMENT, indexInCode, lineHead } from './sourceText';

/** The contents of a list: from just past its opening bracket to its
 *  closing bracket, and its elements in order. */
export interface NodeList {
    open: number;
    close: number;
    elements: readonly ShorelineNode[];
    /** How many array holes come before each element, and after the last. */
    holes: readonly number[];
}

export function propertiesOf(obj: ShorelineNode): ShorelineNode[] {
    return 'properties' in obj && Array.isArray(obj.properties)
        ? obj.properties.filter(isNode)
        : [];
}

/** Whether `prop` is a `key: value` or a shorthand `key` with a fixed name. */
export function isField(prop: ShorelineNode): prop is Property {
    return (
        prop.type === 'Property' &&
        prop.kind === 'init' &&
        !prop.method &&
        propertyName(prop) !== null
    );
}

/** The elements of an array literal, null for each hole. */
export function elementsOf(array: ShorelineNode): (ShorelineNode | null)[] {
    return 'elements' in array && Array.isArray(array.elements)
        ? array.elements.map((element) => (isNode(element) ? element : null))
        : [];
}

/** The property named `name` that decides its value: the last one written. */
export function findProperty(
    obj: ShorelineNode,
    name: string,
): ShorelineNode | null {
    return propertiesOf(obj).findLast((p) => propertyName(p) === name) ?? null;
}

/** The value written after `key:`, or null for any other kind of property. */
export function assignedValue(prop: ShorelineNode): ShorelineNode | null {
    return prop.type === 'Property' &&
        prop.kind === 'init' &&
        !prop.method &&
        !prop.shorthand
        ? prop.value
        : null;
}

/** The text of `node`, with any parentheses around it. */
export function outerText(source: string, node: ShorelineNode): string {
    const { end, start } = outerRange(node);
    return source.slice(start, end);
}

/** Where `node` ends with `bracket`, or null if it was read without one. An
 *  element's own bracket, before `min`, never stands in for it. */
function closingBracket(
    node: ShorelineNode,
    source: string,
    bracket: string,
    min: number,
): number | null {
    const close = node.end - 1;
    return close >= min && source[close] === bracket ? close : null;
}

function bracketList(
    node: ShorelineNode,
    items: readonly (ShorelineNode | null)[],
    source: string,
    bracket: '}' | ']',
): NodeList | null {
    const elements: ShorelineNode[] = [];
    const holes = [0];
    for (const item of items) {
        if (item) {
            elements.push(item);
            holes.push(0);
        } else {
            holes[holes.length - 1]++;
        }
    }
    const open = node.start + 1;
    const last = elements.at(-1);
    const min = last ? outerRange(last).end : open;
    const close = closingBracket(node, source, bracket, min);
    return close === null ? null : { close, elements, holes, open };
}

/** An object literal's properties; null when it has no closing brace. */
export function objectList(
    obj: ShorelineNode,
    source: string,
): NodeList | null {
    return bracketList(obj, propertiesOf(obj), source, '}');
}

/** An array literal's elements; null when it has no closing bracket. */
export function arrayList(
    array: ShorelineNode,
    source: string,
): NodeList | null {
    return bracketList(array, elementsOf(array), source, ']');
}

const BLANK_OR_COMMENT = new RegExp(`(?:\\s|${COMMENT})*`, 'y');

/** Where the `(` of a call's arguments is, or null when it has none. */
export function openParen(call: ShorelineNode, source: string): number | null {
    if (!('callee' in call)) {
        return null;
    }
    const { callee, typeArguments } = call;
    let at = isNode(typeArguments) ? typeArguments.end : outerRange(callee).end;
    while (true) {
        BLANK_OR_COMMENT.lastIndex = at;
        at += BLANK_OR_COMMENT.exec(source)![0].length;
        if (!source.startsWith('?.', at)) {
            return source[at] === '(' ? at : null;
        }
        at += 2;
    }
}

/** Whether `node` stands for something broken text leaves out. */
function isMissing(node: ShorelineNode): boolean {
    return (
        node.end === node.start ||
        // A lone dot.
        (node.type === 'MemberExpression' &&
            isNode(node.object) &&
            isMissing(node.object) &&
            isNode(node.property) &&
            isMissing(node.property))
    );
}

/** The arguments a call is written with, less any missing from broken text. */
export function writtenArguments(call: ShorelineNode): ShorelineNode[] {
    return callArguments(call).filter((arg) => !isMissing(arg));
}

/** A call's arguments; null when it has no closing parenthesis. */
export function argumentList(
    call: ShorelineNode,
    source: string,
): NodeList | null {
    if (!('callee' in call)) {
        return null;
    }
    const elements = writtenArguments(call);
    const last = elements.at(-1);
    const calleeEnd = outerRange(call.callee).end;
    const min = last ? outerRange(last).end : calleeEnd + 1;
    const close = closingBracket(call, source, ')', min);
    const paren = close === null ? null : openParen(call, source);
    return close === null || paren === null
        ? null
        : {
              close,
              elements,
              holes: Array.from({ length: elements.length + 1 }, () => 0),
              open: paren + 1,
          };
}

/**
 * The span that removes element `index` along with one separator. An element
 * on lines of its own goes with those whole lines, its trailing comment
 * included, so its neighbours keep their comments and layout. An inline
 * element goes with the comma after it, or else the one before it.
 */
export function removalSpan(
    source: string,
    { close, elements }: NodeList,
    index: number,
): SourceSpan {
    const { end, start } = outerRange(elements[index]);
    const nextStart =
        index + 1 < elements.length
            ? outerRange(elements[index + 1]).start
            : close;
    const comma = indexInCode(source, ',', end, nextStart);
    const tail = comma === -1 ? end : comma + 1;
    const lineFrom = start - lineHead(source, start).length;
    const lineTo = source.indexOf('\n', tail);
    if (
        lineTo >= 0 &&
        /^\s*$/.test(source.slice(lineFrom, start)) &&
        /^\s*(\/\/[^\n]*)?$/.test(source.slice(tail, lineTo))
    ) {
        return { end: lineTo + 1, start: lineFrom };
    }
    const blank = (i: number) => source[i] === ' ' || source[i] === '\t';
    if (comma !== -1) {
        let to = tail;
        while (blank(to)) {
            to++;
        }
        // Last on its line: take the space before it, not a line break.
        let from = start;
        if (source[to] === '\n' || source[to] === '\r') {
            while (blank(from - 1)) {
                from--;
            }
        }
        return { end: to, start: from };
    }
    const before =
        index === 0
            ? -1
            : indexInCode(
                  source,
                  ',',
                  outerRange(elements[index - 1]).end,
                  start,
              );
    return { end, start: before === -1 ? start : before };
}

/** The edit that removes element `index` of `array`. */
export function removeElement(
    source: string,
    array: ShorelineNode,
    index: number,
): SourceEdit | null {
    const list = arrayList(array, source);
    return list?.elements[index]
        ? { ...removalSpan(source, list, index), text: '' }
        : null;
}

/** Each `key: value` and shorthand `key` of an object literal. */
export function forEachField(
    literal: ShorelineNode,
    visit: (key: string, value: ShorelineNode, field: Property) => void,
): void {
    for (const field of propertiesOf(literal).filter(isField)) {
        const key = propertyName(field);
        if (key !== null) {
            visit(key, field.value, field);
        }
    }
}

/** The items before the first spread: the place of the rest is unknown. */
export function beforeSpread<T extends ShorelineNode | null>(
    items: readonly T[],
): readonly T[] {
    const spread = items.findIndex((item) => item?.type === 'SpreadElement');
    return spread === -1 ? items : items.slice(0, spread);
}

/**
 * Each value `call` gives a parameter: those in order to `names`, then each
 * field of the options written after them. Returns the arguments that could
 * give any.
 */
export function forEachArgument(
    call: ShorelineNode,
    names: readonly string[],
    visit: (name: string, value: ShorelineNode, field?: Property) => void,
): ShorelineNode[] {
    const args = callArguments(call);
    const placed = beforeSpread(args);
    const unread = args.slice(placed.length);
    for (const [i, arg] of placed.entries()) {
        const options = unwrapAssertions(arg);
        if (i < names.length) {
            visit(names[i], arg);
        } else if (i === names.length && options.type === 'ObjectExpression') {
            forEachField(options, visit);
        } else {
            unread.push(arg);
        }
    }
    return unread;
}
