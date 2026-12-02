import { isNode, type ShorelineNode } from '@shoreline/lang';
import type { PrettierConfig } from '../../shared/ipcTypes';

/** The Prettier options generated code follows. */
export interface CodeStyle {
    printWidth: number;
    tabWidth: number;
    useTabs: boolean;
    bracketSpacing: boolean;
    trailingComma: boolean;
    quote: "'" | '"' | '`';
}

export function codeStyleFromPrettier(config: PrettierConfig): CodeStyle {
    return {
        bracketSpacing: config.bracketSpacing !== false,
        printWidth: config.printWidth ?? 80,
        quote:
            config.quotes === 'backtick'
                ? '`'
                : config.singleQuote === true
                  ? "'"
                  : '"',
        tabWidth: config.tabWidth ?? 2,
        trailingComma: (config.trailingComma ?? 'all') !== 'none',
        useTabs: config.useTabs === true,
    };
}

export interface TextEdit {
    span: { start: number; end: number };
    newText: string;
}

export interface ListEdit extends TextEdit {
    elementOffset: number;
}

export const COMMENT_RE = /(\/\*[\s\S]*?\*\/|\/\/[^\n]*)/;
const COMMENTS_GLOBAL = new RegExp(COMMENT_RE.source, 'g');

export function withoutComments(gap: string): string {
    return gap.replace(COMMENTS_GLOBAL, '');
}

export function withoutCommas(gap: string): string {
    return gap
        .split(COMMENT_RE)
        .map((part, i) => (i % 2 === 1 ? part : part.replace(/,/g, '')))
        .join('');
}

export function oneComma(gap: string): string {
    return gap === '' || /^\S/.test(gap) ? `, ${gap}` : `,${gap}`;
}

export function keepFirstComma(gap: string): string {
    let seen = false;
    return gap
        .split(COMMENT_RE)
        .map((part, i) =>
            i % 2 === 1
                ? part
                : part.replace(/,/g, () => {
                      const keep = !seen;
                      seen = true;
                      return keep ? ',' : '';
                  }),
        )
        .join('');
}

export function applyEdit(source: string, edit: TextEdit): string {
    return (
        source.slice(0, edit.span.start) +
        edit.newText +
        source.slice(edit.span.end)
    );
}

export function composeEdits(
    source: string,
    first: TextEdit,
    second: ListEdit,
): ListEdit {
    const firstEnd = first.span.start + first.newText.length;
    const delta = first.newText.length - (first.span.end - first.span.start);
    const toSource = (pos: number, side: 'start' | 'end') => {
        if (pos <= first.span.start) {
            return pos;
        }
        if (pos >= firstEnd) {
            return pos - delta;
        }
        return side === 'start' ? first.span.start : first.span.end;
    };
    const start = Math.min(
        first.span.start,
        toSource(second.span.start, 'start'),
    );
    const end = Math.max(first.span.end, toSource(second.span.end, 'end'));
    const result = applyEdit(applyEdit(source, first), second);
    const secondDelta =
        second.newText.length - (second.span.end - second.span.start);
    return {
        elementOffset: second.span.start + second.elementOffset - start,
        newText: result.slice(start, end + delta + secondDelta),
        span: { end, start },
    };
}

export function lineStart(source: string, pos: number): number {
    return source.lastIndexOf('\n', pos - 1) + 1;
}

export function lineEnd(source: string, pos: number): number {
    const end = source.indexOf('\n', pos);
    if (end === -1) {
        return source.length;
    }
    return end > pos && source[end - 1] === '\r' ? end - 1 : end;
}

export function eolOf(source: string): string {
    return source.includes('\r\n') ? '\r\n' : '\n';
}

export function indentAt(source: string, pos: number): string {
    const start = lineStart(source, pos);
    return /^[ \t]*/.exec(source.slice(start, lineEnd(source, start)))![0];
}

export function indentUnit(layout: CodeStyle): string {
    return layout.useTabs ? '\t' : ' '.repeat(layout.tabWidth);
}

export function visualWidth(text: string, tabWidth: number): number {
    let width = 0;
    for (const ch of text) {
        width += ch === '\t' ? tabWidth : 1;
    }
    return width;
}

export function fitsOnLine(
    source: string,
    edit: TextEdit,
    layout: CodeStyle,
): boolean {
    const line =
        source.slice(lineStart(source, edit.span.start), edit.span.start) +
        edit.newText +
        source.slice(edit.span.end, lineEnd(source, edit.span.end));
    return visualWidth(line, layout.tabWidth) <= layout.printWidth;
}

/** Finds a closing delimiter char (`}`, `]`, `)`) at the end of `node`'s span,
 *  at or after `minPos` so a nested child's closing delimiter is not mistaken for `node`'s. */
export function closingCharStart(
    node: ShorelineNode,
    source: string,
    closeChar: '}' | ']' | ')',
    minPos = node.start + 1,
): number | null {
    if (node.end <= node.start) {
        return null;
    }
    const idx = node.end - 1;
    return idx >= minPos && source[idx] === closeChar ? idx : null;
}

/** Finds the opening `(` and closing `)` offsets of a `CallExpression`. */
export function callParens(
    call: ShorelineNode,
    source: string,
): { open: number; close: number } | null {
    if (!isNode(call.callee)) {
        return null;
    }
    const args = Array.isArray(call.arguments)
        ? call.arguments.filter((a): a is ShorelineNode => isNode(a))
        : [];
    const minClose =
        args.length > 0 ? args[args.length - 1].end : call.callee.end;
    const close = closingCharStart(call, source, ')', minClose);
    if (close === null) {
        return null;
    }
    // Search forward from callee end (skipping optional `?.` and typeArguments) for `(`.
    const afterCallee = isNode(call.typeArguments)
        ? call.typeArguments.end
        : call.callee.end;
    let i = afterCallee;
    while (i < close) {
        if (source[i] === '/' && source[i + 1] === '/') {
            const nl = source.indexOf('\n', i + 2);
            i = nl === -1 ? close : nl + 1;
            continue;
        }
        if (source[i] === '/' && source[i + 1] === '*') {
            const endC = source.indexOf('*/', i + 2);
            i = endC === -1 ? close : endC + 2;
            continue;
        }
        if (source[i] === '(') {
            return { close, open: i + 1 };
        }
        i++;
    }
    return null;
}

/** Finds commas immediately before and after `element` inside `[open, close)`. */
export function commasAroundElement(
    source: string,
    open: number,
    close: number,
    elements: readonly ShorelineNode[],
    element: ShorelineNode,
): {
    before?: { start: number; end: number };
    after?: { start: number; end: number };
} {
    const idx = elements.indexOf(element);
    if (idx < 0) {
        return {};
    }
    const prevEnd = idx > 0 ? elements[idx - 1].end : open;
    const nextStart =
        idx + 1 < elements.length ? elements[idx + 1].start : close;

    const findComma = (
        from: number,
        to: number,
        pickLast: boolean,
    ): { start: number; end: number } | undefined => {
        let found: { start: number; end: number } | undefined;
        let i = from;
        while (i < to) {
            if (source[i] === '/' && source[i + 1] === '/') {
                const nl = source.indexOf('\n', i + 2);
                i = nl === -1 ? to : nl + 1;
                continue;
            }
            if (source[i] === '/' && source[i + 1] === '*') {
                const endC = source.indexOf('*/', i + 2);
                i = endC === -1 ? to : endC + 2;
                continue;
            }
            if (source[i] === ',') {
                found = { end: i + 1, start: i };
                if (!pickLast) {
                    return found;
                }
            }
            i++;
        }
        return found;
    };

    return {
        after: findComma(element.end, nextStart, false),
        before: findComma(prevEnd, element.start, true),
    };
}
