/**
 * Source edits that append to a bracketed, comma-separated list (an object
 * literal's properties, a call's arguments, an array's elements) laid out the
 * way Prettier would print it, without reformatting anything else in the file.
 *
 * Prettier keeps a list expanded when the original has a newline between its
 * opening bracket and first element; otherwise it prints the list on one line
 * when that fits `printWidth`, and an object one property per line when it
 * doesn't.
 *
 * A list that does not parse gets its separators repaired: `f(a,, b)` and
 * `{ a: 1 b: 2 }` never carry into the result. One that still does not parse
 * takes no edit.
 */
import { outerRange, type ShorelineNode } from '../ast';
import { brokenAt, type ParseResult } from '../parser';
import type { ResolvedPrettierOptions } from '../../shared/dsl/prettierOptions';
import {
    argumentList,
    arrayList,
    elementsOf,
    objectList,
    type NodeList,
} from './nodeLists';
import { separatorRepair } from './separatorRepair';
import {
    columns,
    eolOf,
    indentAt,
    indexInCode,
    lineEnd,
    lineHead,
} from './sourceText';
import { strictNodeAt } from './strictParse';
import {
    applyEdit,
    applyEdits,
    growth,
    offsetBefore,
    type SourceEdit,
} from '../textEdit';

/** The Prettier options generated code follows. */
export interface CodeStyle {
    printWidth: number;
    tabWidth: number;
    useTabs: boolean;
    bracketSpacing: boolean;
    /** Whether expanded objects end with a trailing comma. */
    trailingComma: boolean;
    /** Delimiter for generated string literals; never a backtick where a
     *  quoted string is required, such as an object key. */
    quote: "'" | '"' | '`';
}

export function codeStyleFromPrettier(
    config: ResolvedPrettierOptions,
): CodeStyle {
    return {
        bracketSpacing: config.bracketSpacing,
        printWidth: config.printWidth,
        quote:
            config.quotes === 'backtick' ? '`' : config.singleQuote ? "'" : '"',
        tabWidth: config.tabWidth,
        trailingComma: config.trailingComma !== 'none',
        useTabs: config.useTabs,
    };
}

export interface ListEdit extends SourceEdit {
    /** Offset within `text` where the appended element begins. */
    elementOffset: number;
}

/** `first` then `second` (an edit of `first`'s result) as one edit of
 *  `source`. */
function composeEdits(
    source: string,
    first: SourceEdit,
    second: ListEdit,
): ListEdit {
    const edited = applyEdits(source, [first]);
    const start = Math.min(first.start, offsetBefore(edited, second.start));
    const end = Math.max(first.end, offsetBefore(edited, second.end));
    const result = applyEdit(edited.text, second);
    return {
        elementOffset: second.start + second.elementOffset - start,
        end,
        start,
        text: result.slice(start, end + growth(first) + growth(second)),
    };
}

export function indentUnit(layout: CodeStyle): string {
    return layout.useTabs ? '\t' : ' '.repeat(layout.tabWidth);
}

/** `items` in `brackets`, a line each, at the indent of the line at `pos`. */
function itemPerLine(
    source: string,
    pos: number,
    [open, close]: '{}' | '[]',
    items: readonly string[],
    layout: CodeStyle,
): string {
    const nl = eolOf(source);
    const outer = indentAt(source, pos);
    const inner = nl + outer + indentUnit(layout);
    const comma = layout.trailingComma ? ',' : '';
    return `${open}${inner}${items.join(`,${inner}`)}${comma}${nl}${outer}${close}`;
}

/** `props` as an object literal on one line. */
export function objectText(
    props: readonly string[],
    { bracketSpacing }: CodeStyle,
): string {
    const pad = bracketSpacing ? ' ' : '';
    return `{${pad}${props.join(', ')}${pad}}`;
}

/** Whether the line holding a single-line edit stays within printWidth. */
function fitsOnLine(
    source: string,
    edit: SourceEdit,
    layout: CodeStyle,
): boolean {
    const line =
        lineHead(source, edit.start) +
        edit.text +
        source.slice(edit.end, lineEnd(source, edit.end));
    return columns(line, layout.tabWidth) <= layout.printWidth;
}

/** Whether a newline sits between the list's opening bracket and its first
 *  element, which Prettier keeps expanded. */
function isExpanded(source: string, { elements, open }: NodeList): boolean {
    return (
        elements.length > 0 &&
        source.slice(open, outerRange(elements[0]).start).includes('\n')
    );
}

/**
 * Append `element` to a list whose separators are in order, keeping its
 * layout: on its own line in an expanded list, inline otherwise. `pad` goes
 * inside the brackets of a list it is the only element of.
 */
export function appendToList(
    source: string,
    list: NodeList,
    element: string,
    pad = '',
): ListEdit {
    const { close, elements, open } = list;
    const lastElement = elements.at(-1);
    if (!lastElement) {
        // Only whitespace is replaced; a comment-bearing body is kept.
        return source.slice(open, close).trim() === ''
            ? {
                  elementOffset: pad.length,
                  end: close,
                  start: open,
                  text: `${pad}${element}${pad}`,
              }
            : {
                  elementOffset: 0,
                  end: close,
                  start: close,
                  text: element,
              };
    }

    const last = outerRange(lastElement);
    const comma = indexInCode(source, ',', last.end, close);
    const afterLast = comma === -1 ? last.end : comma + 1;

    if (isExpanded(source, list)) {
        // At the end of the last element's line, so a trailing line comment
        // stays attached to the element it annotates.
        const nl = eolOf(source);
        const eol = lineEnd(source, afterLast);
        const insertAt = eol < close ? eol : afterLast;
        const indent = indentAt(source, last.start);
        if (comma !== -1) {
            return {
                elementOffset: nl.length + indent.length,
                end: insertAt,
                start: insertAt,
                text: `${nl}${indent}${element},`,
            };
        }
        const tail = source.slice(last.end, insertAt);
        const text = `,${tail}${nl}${indent}${element}`;
        return {
            elementOffset: text.length - element.length,
            end: insertAt,
            start: last.end,
            text,
        };
    }
    return comma === -1
        ? {
              elementOffset: 2,
              end: last.end,
              start: last.end,
              text: `, ${element}`,
          }
        : {
              elementOffset: 1,
              end: afterLast,
              start: afterLast,
              text: ` ${element}`,
          };
}

/**
 * Rewrite `obj` one property per line with `prop` appended, or null when the
 * object holds comments a rebuild from property text would drop.
 */
function expandObject(
    source: string,
    obj: ShorelineNode,
    { close, elements, open }: NodeList,
    prop: string,
    layout: CodeStyle,
): ListEdit | null {
    let at = open;
    for (const { end, start } of [...elements, { end: close, start: close }]) {
        if (source.slice(at, start).includes('/')) {
            return null;
        }
        at = end;
    }
    const existing = elements.map((p) => source.slice(p.start, p.end));
    const items = [...existing, prop];
    const text = itemPerLine(source, obj.start, '{}', items, layout);
    return {
        elementOffset: text.lastIndexOf(prop),
        end: obj.end,
        start: obj.start,
        text,
    };
}

type ListOf = (node: ShorelineNode, source: string) => NodeList | null;

/**
 * Run `append` on `node`, or null when its list is not closed. A node of a
 * broken statement is read again by itself, its separators repaired if it
 * does not parse; null when it still does not.
 */
function appendTo(
    parsed: ParseResult,
    node: ShorelineNode,
    listOf: ListOf,
    append: (source: string, node: ShorelineNode, list: NodeList) => ListEdit,
): ListEdit | null {
    const { source } = parsed;
    const list = listOf(node, source);
    if (!list) {
        return null;
    }
    if (!brokenAt(parsed, node)) {
        return append(source, node, list);
    }
    const strictAt = (text: string, end: number) => {
        const span = { end, start: node.start };
        const strict = strictNodeAt(text, span, node.type, parsed.dialect);
        const found = strict && listOf(strict.node, text);
        return found && { list: found, node: strict.node };
    };
    const written = strictAt(source, node.end);
    if (written) {
        return append(source, written.node, written.list);
    }
    const repaired = separatorRepair(source, list);
    if (repaired === null) {
        return null;
    }
    const repair = { end: list.close, start: list.open, text: repaired };
    const text = applyEdit(source, repair);
    const found = strictAt(text, node.end + growth(repair));
    return found && found.list.elements.length === list.elements.length
        ? composeEdits(source, repair, append(text, found.node, found.list))
        : null;
}

/** Add `prop` (e.g. `fm: 1`) as the last property of `obj`; null when the
 *  object has no closing brace to append before. */
export function appendObjectProperty(
    parsed: ParseResult,
    obj: ShorelineNode,
    prop: string,
    layout: CodeStyle,
): ListEdit | null {
    const pad = layout.bracketSpacing ? ' ' : '';
    return appendTo(parsed, obj, objectList, (source, o, list) => {
        const edit = appendToList(source, list, prop, pad);
        return isExpanded(source, list) || fitsOnLine(source, edit, layout)
            ? edit
            : (expandObject(source, o, list, prop, layout) ?? edit);
    });
}

/** Append `text` as the last element of the list of `node`. */
function appendElement(
    parsed: ParseResult,
    node: ShorelineNode,
    listOf: typeof argumentList,
    text: string,
): ListEdit | null {
    return appendTo(parsed, node, listOf, (source, _, list) =>
        appendToList(source, list, text),
    );
}

/** Append `text` as the last argument of `call`; null when the call has no
 *  parentheses to append inside. */
export function appendArgument(
    parsed: ParseResult,
    call: ShorelineNode,
    text: string,
): ListEdit | null {
    return appendElement(parsed, call, argumentList, text);
}

/**
 * Append a new trailing object argument `{ prop }` to `call`, its
 * `elementOffset` that of `prop`. Too wide for one line, the object breaks
 * the way Prettier hugs a last-argument object: `f(a, {⏎  prop,⏎})`.
 */
export function appendObjectArgument(
    parsed: ParseResult,
    call: ShorelineNode,
    prop: string,
    layout: CodeStyle,
): ListEdit | null {
    const element = objectText([prop], layout);
    const inline = appendArgument(parsed, call, element);
    if (!inline) {
        return null;
    }
    const at = inline.elementOffset;
    // The edit may span several lines (an expanded call, a repaired
    // multi-line argument list); only the line holding the object counts.
    const result = applyEdit(parsed.source, inline);
    const elementAt = inline.start + at;
    const here = { end: elementAt, start: elementAt, text: '' };
    if (fitsOnLine(result, here, layout)) {
        return { ...inline, elementOffset: at + element.indexOf(prop) };
    }
    const hugged = itemPerLine(result, elementAt, '{}', [prop], layout);
    return {
        ...inline,
        elementOffset: at + hugged.indexOf(prop),
        text:
            inline.text.slice(0, at) +
            hugged +
            inline.text.slice(at + element.length),
    };
}

/** Append `text` as the last element of `array`; null when the array has no
 *  closing bracket to append before. */
export function appendArrayElement(
    parsed: ParseResult,
    array: ShorelineNode,
    text: string,
): ListEdit | null {
    return appendElement(parsed, array, arrayList, text);
}

/** Insert `text` as element `index` of `array`, with the separator it uses. */
export function insertArrayElement(
    parsed: ParseResult,
    array: ShorelineNode,
    index: number,
    text: string,
): SourceEdit | null {
    const { source } = parsed;
    const [first, second] = elementsOf(array).flatMap((e) =>
        e ? outerRange(e) : [],
    );
    const next = elementsOf(array).at(index);
    if (!next) {
        return appendArrayElement(parsed, array, text);
    }
    const at = outerRange(next).start;
    let separator = ' ';
    if (second) {
        const comma = indexInCode(source, ',', first.end, second.start);
        separator = source.slice(comma + 1, second.start);
    } else if (source.slice(array.start, at).includes('\n')) {
        separator = `${eolOf(source)}${indentAt(source, at)}`;
    }
    return { end: at, start: at, text: `${text},${separator}` };
}

/**
 * Write `array` anew with `elements`, a line each when it spans lines or they
 * do not fit on one.
 */
export function rewriteArray(
    source: string,
    { end, start }: ShorelineNode,
    elements: readonly string[],
    layout: CodeStyle,
): SourceEdit {
    const inline = { end, start, text: `[${elements.join(', ')}]` };
    return !source.slice(start, end).includes('\n') &&
        fitsOnLine(source, inline, layout)
        ? inline
        : {
              ...inline,
              text: itemPerLine(source, start, '[]', elements, layout),
          };
}
