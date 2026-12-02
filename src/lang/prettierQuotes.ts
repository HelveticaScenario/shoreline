import { isNode, type ShorelineNode } from './ast';

const NON_CHILD_KEYS = new Set([
    'comments',
    'extra',
    'innerComments',
    'leadingComments',
    'loc',
    'range',
    'tokens',
    'trailingComments',
]);

const KEYED_TYPES = new Set([
    'ClassAccessorProperty',
    'ClassMethod',
    'ClassPrivateProperty',
    'ClassProperty',
    'MethodDefinition',
    'ObjectMethod',
    'ObjectProperty',
    'Property',
    'PropertyDefinition',
    'TSPropertySignature',
    'TSMethodSignature',
]);

const MODULE_SOURCE_TYPES = new Set([
    'ExportAllDeclaration',
    'ExportNamedDeclaration',
    'ImportDeclaration',
    'ImportExpression',
]);

const MODULE_NAME_TYPES = new Set([
    'ExportNamespaceSpecifier',
    'ExportSpecifier',
    'ImportAttribute',
    'ImportSpecifier',
]);

function requiresQuotedString(parent: ShorelineNode, key: string): boolean {
    if (KEYED_TYPES.has(parent.type)) {
        return key === 'key' && !parent.computed;
    }
    if (MODULE_SOURCE_TYPES.has(parent.type)) {
        return key === 'source';
    }
    if (parent.type === 'ExpressionStatement' && key === 'expression') {
        return true;
    }
    return (
        MODULE_NAME_TYPES.has(parent.type) ||
        parent.type === 'JSXAttribute' ||
        parent.type === 'TSLiteralType'
    );
}

/**
 * Converts a quoted string body to a template literal body, returning null
 * if it contains legacy octal or `\8`/`\9` escapes forbidden in templates.
 */
export function quotedToTemplateBody(quotedBody: string): string | null {
    let out = '';
    for (let i = 0; i < quotedBody.length; i++) {
        const ch = quotedBody[i];
        if (ch === '\\') {
            const next = quotedBody[i + 1];
            if (
                /[1-9]/.test(next) ||
                (next === '0' && /\d/.test(quotedBody[i + 2] ?? ''))
            ) {
                return null;
            }
            out += next === "'" || next === '"' ? next : ch + next;
            i++;
        } else if (ch === '`') {
            out += '\\`';
        } else if (ch === '$' && quotedBody[i + 1] === '{') {
            out += '\\$';
        } else {
            out += ch;
        }
    }
    return out;
}

function literalToTemplate(node: ShorelineNode): ShorelineNode | null {
    if (typeof node.value !== 'string' || typeof node.raw !== 'string') {
        return null;
    }
    const body = quotedToTemplateBody(node.raw.slice(1, -1));
    if (body === null) {
        return null;
    }
    return {
        end: node.end,
        expressions: [],
        loc: node.loc,
        quasis: [
            {
                end: node.end - 1,
                start: node.start + 1,
                tail: true,
                type: 'TemplateElement',
                value: { cooked: node.value, raw: body },
            },
        ],
        range: [node.start, node.end],
        start: node.start,
        type: 'TemplateLiteral',
    };
}

function templateToLiteral(
    node: ShorelineNode,
    parent: ShorelineNode,
): ShorelineNode | null {
    const expressions = node.expressions as unknown[];
    if (
        !Array.isArray(expressions) ||
        expressions.length > 0 ||
        parent.type === 'TaggedTemplateExpression' ||
        parent.type === 'ExpressionStatement'
    ) {
        return null;
    }
    const [quasi] = node.quasis as {
        value: { cooked: string | null; raw: string };
    }[];
    const { cooked, raw } = quasi.value;
    if (cooked === null || /[\n\r\u2028\u2029]/.test(raw)) {
        return null;
    }
    const body = raw.replace(/\\([\s\S])/g, (escape, ch: string) =>
        ch === '`' || ch === '$' ? ch : escape,
    );
    return {
        end: node.end,
        loc: node.loc,
        range: [node.start, node.end],
        raw: `"${body}"`,
        start: node.start,
        type: 'Literal',
        value: cooked,
    };
}

export function rewriteQuotes(node: ShorelineNode, toBackticks: boolean): void {
    for (const key of Object.keys(node)) {
        if (NON_CHILD_KEYS.has(key)) {
            continue;
        }
        const value = node[key];
        const children = Array.isArray(value) ? value : [value];
        children.forEach((child, index) => {
            if (!isNode(child)) {
                return;
            }
            let replacement: ShorelineNode | null = null;
            if (toBackticks) {
                if (
                    child.type === 'Literal' &&
                    typeof child.value === 'string' &&
                    !requiresQuotedString(node, key)
                ) {
                    replacement = literalToTemplate(child);
                }
            } else if (child.type === 'TemplateLiteral') {
                replacement = templateToLiteral(child, node);
            }
            if (replacement === null) {
                rewriteQuotes(child, toBackticks);
            } else if (Array.isArray(value)) {
                value[index] = replacement;
            } else {
                node[key] = replacement;
            }
        });
    }
}
