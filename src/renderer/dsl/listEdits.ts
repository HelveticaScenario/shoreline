/**
 * Source edits that append to a bracketed, comma-separated list (object
 * properties, call arguments, array elements) in Prettier style without
 * reformatting the rest of the file.
 */
import {
    isNode,
    parseShoreline,
    walkAst,
    type ParseResult,
    type ShorelineNode,
} from '@shoreline/lang';
import {
    applyEdit,
    callParens,
    closingCharStart,
    codeStyleFromPrettier,
    composeEdits,
    eolOf,
    fitsOnLine,
    indentAt,
    indentUnit,
    keepFirstComma,
    lineEnd,
    oneComma,
    withoutCommas,
    withoutComments,
    type CodeStyle,
    type ListEdit,
    type TextEdit,
} from './listEditUtils';

export {
    callParens,
    closingCharStart,
    codeStyleFromPrettier,
    eolOf,
    fitsOnLine,
    indentAt,
    indentUnit,
    lineEnd,
    type CodeStyle,
    type ListEdit,
    type TextEdit,
};

interface ListShape {
    open: number;
    close: number;
    elements: readonly ShorelineNode[];
    /** Number of elision holes (`null` array entries) in each gap `0..elements.length`. */
    holeCounts?: readonly number[];
    pad: string;
}

function bracketShape(
    node: ShorelineNode,
    rawElements: readonly (ShorelineNode | null)[],
    source: string,
    pad: string,
    closeChar: '}' | ']',
): ListShape | null {
    const elements: ShorelineNode[] = [];
    const holeCounts: number[] = [];
    let holes = 0;
    let hasHoles = false;
    for (const e of rawElements) {
        if (isNode(e)) {
            holeCounts.push(holes);
            elements.push(e);
            holes = 0;
        } else {
            holes++;
            hasHoles = true;
        }
    }
    holeCounts.push(holes);
    const minClose =
        elements.length > 0
            ? elements[elements.length - 1].end
            : node.start + 1;
    const close = closingCharStart(node, source, closeChar, minClose);
    if (close === null) {
        return null;
    }
    return {
        close,
        elements,
        ...(hasHoles ? { holeCounts } : {}),
        open: node.start + 1,
        pad,
    };
}

const objectShape =
    (layout: CodeStyle) => (o: ShorelineNode, parsed: ParseResult) =>
        bracketShape(
            o,
            Array.isArray(o.properties) ? o.properties : [],
            parsed.source,
            layout.bracketSpacing ? ' ' : '',
            '}',
        );

function argumentShape(
    call: ShorelineNode,
    parsed: ParseResult,
): ListShape | null {
    const parens = callParens(call, parsed.source);
    if (!parens) {
        return null;
    }
    const args = Array.isArray(call.arguments)
        ? call.arguments.filter((a): a is ShorelineNode => isNode(a))
        : [];
    return { ...parens, elements: args, pad: '' };
}

function isExpanded(source: string, list: ListShape): boolean {
    const first = list.elements[0];
    return (
        first !== undefined &&
        source.slice(list.open, first.start).includes('\n')
    );
}

function appendToList(
    source: string,
    list: ListShape,
    element: string,
): ListEdit {
    const { open, close, elements, pad } = list;
    if (elements.length === 0) {
        const inner = source.slice(open, close);
        if (inner.trim() === '') {
            return {
                elementOffset: pad.length,
                newText: `${pad}${element}${pad}`,
                span: { end: close, start: open },
            };
        }
        return {
            elementOffset: 0,
            newText: element,
            span: { end: close, start: close },
        };
    }

    const last = elements[elements.length - 1];
    const comma = /^(?:\s|\/\*[\s\S]*?\*\/|\/\/[^\n]*)*,/.exec(
        source.slice(last.end, close),
    );
    const afterLast = comma ? last.end + comma[0].length : last.end;

    if (isExpanded(source, list)) {
        const nl = eolOf(source);
        const eol = lineEnd(source, afterLast);
        const insertAt = eol < close ? eol : afterLast;
        const indent = indentAt(source, last.start);
        if (comma) {
            return {
                elementOffset: nl.length + indent.length,
                newText: `${nl}${indent}${element},`,
                span: { end: insertAt, start: insertAt },
            };
        }
        const tail = source.slice(last.end, insertAt);
        const newText = `,${tail}${nl}${indent}${element}`;
        return {
            elementOffset: newText.length - element.length,
            newText,
            span: { end: insertAt, start: last.end },
        };
    }
    return comma
        ? {
              elementOffset: 1,
              newText: ` ${element}`,
              span: { end: afterLast, start: afterLast },
          }
        : {
              elementOffset: 2,
              newText: `, ${element}`,
              span: { end: last.end, start: last.end },
          };
}

function expandObject(
    source: string,
    obj: ShorelineNode,
    prop: string,
    layout: CodeStyle,
): ListEdit | null {
    const props = Array.isArray(obj.properties)
        ? obj.properties.filter((p): p is ShorelineNode => isNode(p))
        : [];
    let residual = source.slice(obj.start, obj.end);
    for (const p of props) {
        residual = residual.replace(source.slice(p.start, p.end), '');
    }
    if (/\/[/*]/.test(residual)) {
        return null;
    }
    const nl = eolOf(source);
    const outer = indentAt(source, obj.start);
    const inner = outer + indentUnit(layout);
    const existing = props
        .map((p) => `${inner}${source.slice(p.start, p.end)},${nl}`)
        .join('');
    const head = `{${nl}${existing}${inner}`;
    return {
        elementOffset: head.length,
        newText: `${head}${prop}${layout.trailingComma ? ',' : ''}${nl}${outer}}`,
        span: { end: obj.end, start: obj.start },
    };
}

function separatorRepair(
    source: string,
    { open, close, elements, holeCounts }: ListShape,
): TextEdit | null {
    let changed = false;
    let text = '';
    let at = open;
    for (let i = 0; i <= elements.length; i++) {
        const element = elements[i];
        const gapEnd = element ? element.start : close;
        const gap = source.slice(at, gapEnd);
        if (!/^[\s,]*$/.test(withoutComments(gap))) {
            return null;
        }
        const commas = withoutComments(gap).split(',').length - 1;
        const holes = holeCounts?.[i] ?? 0;
        const kind = i === 0 ? 'leading' : element ? 'between' : 'trailing';
        const right =
            kind === 'between'
                ? commas === 1 + holes
                : kind === 'trailing'
                  ? commas >= holes && commas <= 1 + holes
                  : commas === holes;
        if (right) {
            text += gap;
        } else {
            changed = true;
            text +=
                kind === 'leading'
                    ? withoutCommas(gap)
                    : commas === 0
                      ? oneComma(gap)
                      : keepFirstComma(gap);
        }
        if (element) {
            text += source.slice(gapEnd, element.end);
            at = element.end;
        }
    }
    return changed
        ? { newText: text, span: { end: close, start: open } }
        : null;
}

function nodeAt(
    parsed: ParseResult,
    start: number,
    end: number,
    type: string,
): ShorelineNode | undefined {
    let match: ShorelineNode | undefined;
    walkAst(parsed.program, (node) => {
        if (match || node.end < start || node.start > start) {
            return false;
        }
        if (node.type === type && node.start === start && node.end === end) {
            match = node;
            return false;
        }
    });
    return match;
}

function withRepairedSeparators(
    parsed: ParseResult,
    node: ShorelineNode,
    shapeOf: (node: ShorelineNode, p: ParseResult) => ListShape,
    append: (p: ParseResult, node: ShorelineNode) => ListEdit,
): ListEdit {
    const repair = separatorRepair(parsed.source, shapeOf(node, parsed));
    if (!repair) {
        return append(parsed, node);
    }
    const repairedText = applyEdit(parsed.source, repair);
    const repaired = parseShoreline(repairedText, { recover: true });
    const shift = repair.newText.length - (repair.span.end - repair.span.start);
    const again = nodeAt(repaired, node.start, node.end + shift, node.type);
    if (!again) {
        return append(parsed, node);
    }
    return composeEdits(parsed.source, repair, append(repaired, again));
}

export function appendObjectProperty(
    parsed: ParseResult,
    obj: ShorelineNode,
    prop: string,
    layout: CodeStyle,
): ListEdit | null {
    const shape = objectShape(layout);
    if (!shape(obj, parsed)) {
        return null;
    }
    return withRepairedSeparators(
        parsed,
        obj,
        (o, p) => shape(o, p)!,
        (p, o) => {
            const list = shape(o, p)!;
            const edit = appendToList(p.source, list, prop);
            return isExpanded(p.source, list) ||
                fitsOnLine(p.source, edit, layout)
                ? edit
                : (expandObject(p.source, o, prop, layout) ?? edit);
        },
    );
}

export function appendArgument(
    parsed: ParseResult,
    call: ShorelineNode,
    text: string,
): ListEdit | null {
    if (!argumentShape(call, parsed)) {
        return null;
    }
    return withRepairedSeparators(
        parsed,
        call,
        (c, p) => argumentShape(c, p)!,
        (p, c) => appendToList(p.source, argumentShape(c, p)!, text),
    );
}

export function appendObjectArgument(
    parsed: ParseResult,
    call: ShorelineNode,
    prop: string,
    layout: CodeStyle,
): ListEdit | null {
    const pad = layout.bracketSpacing ? ' ' : '';
    const element = `{${pad}${prop}${pad}}`;
    const inline = appendArgument(parsed, call, element);
    if (!inline) {
        return null;
    }
    const at = inline.elementOffset;
    const result = applyEdit(parsed.source, inline);
    const elementAt = inline.span.start + at;
    const here = { newText: '', span: { end: elementAt, start: elementAt } };
    if (fitsOnLine(result, here, layout)) {
        return { ...inline, elementOffset: at + 1 + pad.length };
    }
    const nl = eolOf(parsed.source);
    const outer = indentAt(result, elementAt);
    const head = `{${nl}${outer}${indentUnit(layout)}`;
    const hugged = `${head}${prop}${layout.trailingComma ? ',' : ''}${nl}${outer}}`;
    return {
        elementOffset: at + head.length,
        newText:
            inline.newText.slice(0, at) +
            hugged +
            inline.newText.slice(at + element.length),
        span: inline.span,
    };
}

export function appendArrayElement(
    parsed: ParseResult,
    array: ShorelineNode,
    text: string,
): ListEdit | null {
    const shape = (a: ShorelineNode, p: ParseResult) =>
        bracketShape(
            a,
            Array.isArray(a.elements) ? a.elements : [],
            p.source,
            '',
            ']',
        );
    if (!shape(array, parsed)) {
        return null;
    }
    return withRepairedSeparators(
        parsed,
        array,
        (a, p) => shape(a, p)!,
        (p, a) => appendToList(p.source, shape(a, p)!, text),
    );
}
