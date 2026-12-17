/**
 * Quotes the strings in DSL source the way Format Document would for a
 * quote style, leaving everything else as written.
 */
import type { QuoteStyle } from '../shared/ipcTypes';
import type { ShorelineNode } from './ast';
import type { PatchDialect } from './dialect';
import { parseShoreline } from './parser';
import {
    quotedString,
    quotedToTemplateBody,
    requiresQuotedString,
    templateToQuoted,
} from './prettierQuotes';
import { applyEdits, type SourceEdit } from './textEdit';
import { walkAst } from './walk';

function rewriteString(
    raw: string,
    parent: ShorelineNode,
    key: string,
    quotes: QuoteStyle,
): string | null {
    const body = raw.slice(1, -1);
    // Prettier leaves a directive that holds a quote as it is written.
    if (
        parent.type === 'ExpressionStatement' &&
        typeof parent.directive === 'string' &&
        /["']/.test(body)
    ) {
        return null;
    }
    if (quotes === 'backtick' && !requiresQuotedString(parent, key)) {
        const template = quotedToTemplateBody(body);
        if (template !== null) {
            return `\`${template}\``;
        }
    }
    return quotedString(body, raw[0], quotes);
}

function isQuoted(raw: string, quotes: string): boolean {
    return raw.length >= 2 && quotes.includes(raw[0]) && raw.endsWith(raw[0]);
}

/**
 * `code` with every string quoted for `quotes`; nothing else changes.
 */
export function requote(
    code: string,
    quotes: QuoteStyle,
    dialect: PatchDialect = 'sl',
): string {
    const { program } = parseShoreline(code, { cache: false, dialect });
    const edits: SourceEdit[] = [];
    walkAst(program, (node, parent, key) => {
        if (!parent || key === null) {
            return;
        }
        const raw = code.slice(node.start, node.end);
        let text: string | null = null;
        if (node.type === 'Literal' && isQuoted(raw, `'"`)) {
            text = rewriteString(raw, parent, key, quotes);
        } else if (
            node.type === 'TemplateLiteral' &&
            node.expressions.length === 0 &&
            isQuoted(raw, '`')
        ) {
            text = templateToQuoted(raw.slice(1, -1), parent, key, quotes);
        }
        if (text !== null) {
            edits.push({ end: node.end, start: node.start, text });
        }
    });
    return applyEdits(code, edits).text;
}

/** `markdown` with the strings in its JavaScript code blocks quoted for `quotes`. */
export function requoteMarkdown(markdown: string, quotes: QuoteStyle): string {
    return markdown.replace(
        /^(```(?:js|javascript)\b[^\n]*\n)([\s\S]*?)^```/gm,
        (_match, open: string, code: string) =>
            `${open}${requote(code, quotes)}\`\`\``,
    );
}
