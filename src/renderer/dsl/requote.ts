/**
 * Quotes the strings in DSL source the way Format Document would for a
 * quote style, leaving everything else as written.
 */
import {
    parseShoreline,
    walkAst,
    type Literal,
    type ShorelineNode,
} from '@shoreline/lang';
import { quotedToTemplateBody } from '../../lang/prettierQuotes';
import type { QuoteStyle } from '../../shared/ipcTypes';

const KEYED_PARENTS = new Set([
    'Property',
    'ObjectProperty',
    'MethodDefinition',
    'PropertyDefinition',
    'TSPropertySignature',
    'TSMethodSignature',
]);

const MODULE_PARENTS = new Set([
    'ImportDeclaration',
    'ExportNamedDeclaration',
    'ExportAllDeclaration',
    'ImportExpression',
    'ImportSpecifier',
    'ExportSpecifier',
    'ImportAttribute',
]);

function requiresQuotedString(
    parent: ShorelineNode | null,
    key: string | null,
): boolean {
    if (!parent) {
        return false;
    }
    if (KEYED_PARENTS.has(parent.type)) {
        return key === 'key' && !parent.computed;
    }
    return MODULE_PARENTS.has(parent.type) || parent.type === 'JSXAttribute';
}

type Quote = "'" | '"';

function quoteFor(body: string, preferred: Quote): Quote {
    const other = preferred === "'" ? '"' : "'";
    const count = (q: string) => body.split(q).length - 1;
    return count(preferred) > count(other) ? other : preferred;
}

function quoted(body: string, from: string | null, quote: Quote): string {
    if (from === quote) {
        return `${quote}${body}${quote}`;
    }
    const other = quote === "'" ? '"' : "'";
    const inner = body.replace(
        /\\([\s\S])|(["'])/g,
        (escape, escaped: string | undefined, bare: string | undefined) => {
            if (escaped === other) {
                return escaped;
            }
            return bare === quote ? `\\${bare}` : escape;
        },
    );
    return `${quote}${inner}${quote}`;
}

function isDirective(
    stmt: ShorelineNode,
    parent: ShorelineNode | null,
): boolean {
    if (
        !parent ||
        (parent.type !== 'Program' && parent.type !== 'BlockStatement')
    ) {
        return false;
    }
    const body = parent.body as ShorelineNode[] | undefined;
    if (!Array.isArray(body)) {
        return false;
    }
    for (const sibling of body) {
        if (sibling === stmt) {
            return true;
        }
        if (
            sibling.type !== 'ExpressionStatement' ||
            (sibling.expression as ShorelineNode | undefined)?.type !==
                'Literal' ||
            typeof (sibling.expression as Literal).value !== 'string'
        ) {
            return false;
        }
    }
    return false;
}

function hasOctalEscape(body: string): boolean {
    for (let i = 0; i < body.length; i++) {
        if (body[i] === '\\') {
            const next = body[i + 1];
            if (
                /[1-9]/.test(next) ||
                (next === '0' && /\d/.test(body[i + 2] ?? ''))
            ) {
                return true;
            }
            i++;
        }
    }
    return false;
}

function rewriteString(
    raw: string,
    parent: ShorelineNode | null,
    grandparent: ShorelineNode | null,
    key: string | null,
    quotes: QuoteStyle,
): string | null {
    const body = raw.slice(1, -1);
    const preferred: Quote = quotes === 'double' ? '"' : "'";
    const isExprStmt = parent?.type === 'ExpressionStatement';
    if (isExprStmt && parent && isDirective(parent, grandparent)) {
        return /["']/.test(body) ? null : `${preferred}${body}${preferred}`;
    }
    if (
        quotes === 'backtick' &&
        !isExprStmt &&
        !requiresQuotedString(parent, key)
    ) {
        const template = quotedToTemplateBody(body);
        if (template !== null) {
            return `\`${template}\``;
        }
    }
    return quoted(body, raw[0], quoteFor(body, preferred));
}

function rewriteTemplate(
    raw: string,
    parent: ShorelineNode | null,
    quotes: QuoteStyle,
): string | null {
    if (
        quotes === 'backtick' ||
        parent?.type === 'TaggedTemplateExpression' ||
        parent?.type === 'ExpressionStatement'
    ) {
        return null;
    }
    const body = raw.slice(1, -1);
    if (/[\n\r\u2028\u2029]/.test(body) || hasOctalEscape(body)) {
        return null;
    }
    const plain = body.replace(/\\([\s\S])/g, (escape, ch: string) =>
        ch === '`' || ch === '$' ? ch : escape,
    );
    const preferred: Quote = quotes === 'double' ? '"' : "'";
    return quoted(plain, null, quoteFor(plain, preferred));
}

/**
 * `code` with every string quoted for `quotes`; nothing else changes.
 */
export function requote(code: string, quotes: QuoteStyle): string {
    const parsed = parseShoreline(code, { recover: true });
    const edits: { start: number; end: number; text: string }[] = [];
    const parents = new WeakMap<ShorelineNode, ShorelineNode>();

    walkAst(parsed.program, (node, parent, key) => {
        if (parent) {
            parents.set(node, parent);
        }
        if (
            node.type === 'Literal' &&
            typeof (node as unknown as Literal).value === 'string'
        ) {
            const raw = code.slice(node.start, node.end);
            if (
                raw.length >= 2 &&
                (raw[0] === "'" || raw[0] === '"') &&
                raw[raw.length - 1] === raw[0]
            ) {
                const gp = parent ? (parents.get(parent) ?? null) : null;
                const text = rewriteString(raw, parent, gp, key, quotes);
                if (text !== null) {
                    edits.push({ end: node.end, start: node.start, text });
                }
            }
        } else if (
            node.type === 'TemplateLiteral' &&
            Array.isArray(node.expressions) &&
            node.expressions.length === 0
        ) {
            const raw = code.slice(node.start, node.end);
            if (
                raw.length >= 2 &&
                raw[0] === '`' &&
                raw[raw.length - 1] === '`'
            ) {
                const text = rewriteTemplate(raw, parent, quotes);
                if (text !== null) {
                    edits.push({ end: node.end, start: node.start, text });
                }
            }
        }
    });

    let out = code;
    for (const edit of edits.reverse()) {
        out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
    }
    return out;
}

/** `markdown` with the strings in its JavaScript code blocks quoted for `quotes`. */
export function requoteMarkdown(markdown: string, quotes: QuoteStyle): string {
    return markdown.replace(
        /^(```(?:js|javascript)\b[^\n]*\n)([\s\S]*?)^```/gm,
        (_match, open: string, code: string) =>
            `${open}${requote(code, quotes)}\`\`\``,
    );
}
