import type { QuoteStyle } from '../shared/ipcTypes';
import { openNode, type BaseNode } from './nodeBase';

/** The key that holds the name of each node whose name may be quoted or not. */
const NAME_KEYS: ReadonlyMap<string, string> = new Map([
    ['MethodDefinition', 'key'],
    ['Property', 'key'],
    ['PropertyDefinition', 'key'],
    ['TSAbstractMethodDefinition', 'key'],
    ['TSEnumMember', 'id'],
    ['TSMethodSignature', 'key'],
    ['TSPropertySignature', 'key'],
]);

const MODULE_SOURCE_TYPES = new Set([
    'ExportAllDeclaration',
    'ExportNamedDeclaration',
    'ImportDeclaration',
    'ImportExpression',
]);

/** Nodes whose every string must be quoted. */
const QUOTED_TYPES = new Set([
    'ExportSpecifier',
    'ImportAttribute',
    'ImportSpecifier',
    'TSExternalModuleReference',
    'TSImportType',
    'TSLiteralType',
]);

/**
 * Whether the expression at `key` of `parent` is a whole statement or a whole
 * track, where a template literal would tag the line before it or a quoted
 * string would read as a directive.
 */
export function standsAlone(parent: BaseNode, key: string): boolean {
    return (
        (parent.type === 'ExpressionStatement' && key === 'expression') ||
        ((parent.type === 'TrackStatement' ||
            parent.type === 'ValueBindingStatement') &&
            key === 'body')
    );
}

/** Whether what is at `key` of `parent` is its name, quoted or not. */
export function isPlainName(parent: BaseNode, key: string): boolean {
    return NAME_KEYS.get(parent.type) === key && !openNode(parent).computed;
}

/** Whether a string at `key` of `parent` must stay a quoted string. */
export function requiresQuotedString(parent: BaseNode, key: string): boolean {
    if (MODULE_SOURCE_TYPES.has(parent.type)) {
        return key === 'source' || key === 'exported';
    }
    return (
        isPlainName(parent, key) ||
        (parent.type === 'TSModuleDeclaration' && key === 'id') ||
        QUOTED_TYPES.has(parent.type) ||
        standsAlone(parent, key)
    );
}

/** Escapes a quoted string's body for a template literal. */
export function templateBody(quotedBody: string): string {
    return quotedBody.replace(/\\[\s\S]|`|\$\{/g, (match) => {
        if (match === "\\'" || match === '\\"') {
            return match[1];
        }
        return match === '`' || match === '${' ? `\\${match}` : match;
    });
}

/**
 * Converts a quoted string body to a template literal body, returning null
 * if it contains legacy octal or `\8`/`\9` escapes forbidden in templates.
 */
export function quotedToTemplateBody(quotedBody: string): string | null {
    for (const [escape] of quotedBody.matchAll(/\\(?:0\d|[\s\S])/g)) {
        if (/[1-9]$|0\d/.test(escape)) {
            return null;
        }
    }
    return templateBody(quotedBody);
}

/**
 * A string between quotes: `body` as written between `from`, or between
 * neither quote, with the escapes its own quote needs. The quote is the
 * style's own, or the other one when that needs fewer escapes.
 */
export function quotedString(
    body: string,
    from: string | null,
    quotes: QuoteStyle,
): string {
    const preferred = quotes === 'double' ? '"' : "'";
    const alternate = preferred === "'" ? '"' : "'";
    const count = (q: string) => body.split(q).length - 1;
    const quote = count(preferred) > count(alternate) ? alternate : preferred;
    if (from === quote) {
        return `${quote}${body}${quote}`;
    }
    const inner = body.replace(
        /\\([\s\S])|(["'])/g,
        (escape, escaped: string | undefined, bare: string | undefined) => {
            if (escaped === '"' || escaped === "'") {
                return escaped === quote ? escape : escaped;
            }
            return bare === quote ? `\\${bare}` : escape;
        },
    );
    return `${quote}${inner}${quote}`;
}

/**
 * The quoted string that a plain template literal at `key` of `parent`, whose
 * text is `body`, is written as; null when it stays a template.
 */
export function templateToQuoted(
    body: string,
    parent: BaseNode,
    key: string,
    quotes: QuoteStyle,
): string | null {
    if (
        quotes === 'backtick' ||
        parent.type === 'TaggedTemplateExpression' ||
        standsAlone(parent, key) ||
        /[\n\r\u2028\u2029]/.test(body) ||
        quotedToTemplateBody(body) === null
    ) {
        return null;
    }
    const plain = body.replace(/\\([\s\S])/g, (escape, ch: string) =>
        ch === '`' || ch === '$' ? ch : escape,
    );
    return quotedString(plain, null, quotes);
}
