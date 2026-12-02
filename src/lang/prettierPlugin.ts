/**
 * Prettier 3.10 plugin for Shoreline built directly on `@shoreline/lang` and
 * `prettier/plugins/estree` (no `prettier/plugins/babel` or `typescript` 5.x).
 */
import type { AstPath, Doc, Plugin, Printer, SupportOptions } from 'prettier';
import * as prettierEstree from 'prettier/plugins/estree';
import {
    isInlineBindingExpression,
    isInvalidPatternQuote,
    isNode,
    isTrackStatement,
    type ShorelineNode,
} from './ast';
import { parseShoreline } from './parser';
import { quotedToTemplateBody, rewriteQuotes } from './prettierQuotes';
import { withWetChains } from './prettierWetChain';
import { canonicalizeTrackLabel } from './trackLabels';

export { quotedToTemplateBody };

export const SHORELINE_PARSER = 'shoreline';
export type QuoteStyle = 'single' | 'double' | 'backtick';

const estreePrinter = (
    prettierEstree as unknown as { printers: { estree: Printer } }
).printers.estree;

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

const SHORELINE_BINDING_TYPE = 'shorelineBindingType';

const TS_SIG_NODE_TYPES = new Set([
    'TSFunctionType',
    'TSConstructorType',
    'TSCallSignatureDeclaration',
    'TSConstructSignatureDeclaration',
    'TSMethodSignature',
    'TSDeclareFunction',
    'TSDeclareMethod',
]);

function normalizeForPrettier(
    node: ShorelineNode,
    source: string,
): ShorelineNode {
    if (isTrackStatement(node)) {
        const canonicalLabel = canonicalizeTrackLabel(node.label.raw);
        const normalizedBody = normalizeForPrettier(node.body, source);
        const exprStmt: ShorelineNode = {
            end: node.end,
            expression: normalizedBody,
            loc: normalizedBody.loc,
            range: [node.body.start, node.end],
            start: node.body.start,
            type: 'ExpressionStatement',
        };
        return {
            body: exprStmt,
            end: node.end,
            label: {
                end: node.label.end,
                name: canonicalLabel,
                range: [node.label.start, node.label.end],
                start: node.label.start,
                type: 'Identifier',
            },
            loc: node.loc,
            range: node.range,
            start: node.start,
            type: 'LabeledStatement',
        };
    }

    if (isInlineBindingExpression(node)) {
        const left = normalizeForPrettier(node.id, source);
        const right = normalizeForPrettier(node.right, source);
        if (node.typeAnnotation && isNode(node.typeAnnotation.typeAnnotation)) {
            const ta = node.typeAnnotation.typeAnnotation;
            left[SHORELINE_BINDING_TYPE] = source.slice(ta.start, ta.end);
        }
        return {
            end: node.end,
            left,
            loc: node.loc,
            operator: ':=',
            range: node.range,
            right,
            start: node.start,
            type: 'AssignmentExpression',
        };
    }

    if (isInvalidPatternQuote(node)) {
        return {
            end: node.end,
            loc: node.loc,
            quasi: {
                end: node.end,
                expressions: [],
                quasis: [
                    {
                        end: node.end - 1,
                        start: node.start + 2,
                        tail: true,
                        type: 'TemplateElement',
                        value: { cooked: node.body, raw: node.body },
                    },
                ],
                start: node.start + 1,
                type: 'TemplateLiteral',
            },
            range: node.range,
            rawShorelinePatternQuote: source.slice(node.start, node.end),
            start: node.start,
            tag: {
                end: node.start + 1,
                name: '$',
                start: node.start,
                type: 'Identifier',
            },
            type: 'TaggedTemplateExpression',
        };
    }

    if (node.type === 'TSTypeParameter' && typeof node.name === 'string') {
        const nameStr = node.name;
        node.name = {
            end: node.start + nameStr.length,
            name: nameStr,
            range: [node.start, node.start + nameStr.length],
            start: node.start,
            type: 'Identifier',
        };
    }

    if (
        node.type === 'TSMappedType' &&
        isNode(node.typeParameter) &&
        !node.key
    ) {
        const tp = node.typeParameter;
        node.key =
            typeof tp.name === 'string'
                ? {
                      end: tp.start + tp.name.length,
                      name: tp.name,
                      range: [tp.start, tp.start + tp.name.length],
                      start: tp.start,
                      type: 'Identifier',
                  }
                : tp.name;
        node.constraint = tp.constraint;
    }

    if (
        TS_SIG_NODE_TYPES.has(node.type) &&
        Array.isArray(node.parameters) &&
        !node.params
    ) {
        node.params = node.parameters;
        delete node.parameters;
        if (node.typeAnnotation && !node.returnType) {
            node.returnType = node.typeAnnotation;
            delete node.typeAnnotation;
        }
    }

    for (const key of Object.keys(node)) {
        if (NON_CHILD_KEYS.has(key)) {
            continue;
        }
        const value = node[key];
        if (Array.isArray(value)) {
            for (let i = 0; i < value.length; i++) {
                if (isNode(value[i])) {
                    value[i] = normalizeForPrettier(value[i], source);
                }
            }
        } else if (isNode(value)) {
            node[key] = normalizeForPrettier(value, source);
        }
    }

    return node;
}

function standsAlone(path: AstPath<ShorelineNode>): boolean {
    const { node, parent, key } = path;
    if (!parent) {
        return false;
    }
    return (
        ((parent.type === 'CallExpression' ||
            parent.type === 'OptionalCallExpression' ||
            parent.type === 'NewExpression') &&
            key === 'arguments') ||
        (parent.type === 'ArrayExpression' && key === 'elements') ||
        ((parent.type === 'Property' || parent.type === 'ObjectProperty') &&
            parent.value === node)
    );
}

function unbracketed(doc: Doc): Doc {
    return Array.isArray(doc) &&
        doc.length === 3 &&
        doc[0] === '(' &&
        doc[2] === ')'
        ? doc[1]
        : doc;
}

function withInlineBindings(printer: Printer): Printer {
    return {
        ...printer,
        print(path, options, print, args) {
            const node = path.node as ShorelineNode;
            if (typeof node.rawShorelinePatternQuote === 'string') {
                return node.rawShorelinePatternQuote;
            }
            const printed = printer.print(path, options, print, args);
            if (typeof node[SHORELINE_BINDING_TYPE] === 'string') {
                return [printed, ': ', node[SHORELINE_BINDING_TYPE]];
            }
            return node.type === 'AssignmentExpression' &&
                node.operator === ':=' &&
                standsAlone(path as AstPath<ShorelineNode>)
                ? unbracketed(printed)
                : printed;
        },
    };
}

export const shorelinePrettierOptions: SupportOptions = {
    quotes: {
        category: 'Shoreline',
        choices: [
            { description: 'Single quotes', value: 'single' },
            { description: 'Double quotes', value: 'double' },
            { description: 'Backtick template literals', value: 'backtick' },
        ],
        default: 'single',
        description: 'String literal quote style for Shoreline patches.',
        type: 'choice',
    },
    shorelineQuoteStyle: {
        category: 'Shoreline',
        choices: [
            { description: 'Single quotes', value: 'single' },
            { description: 'Double quotes', value: 'double' },
            { description: 'Backtick template literals', value: 'backtick' },
        ],
        description: 'Alias for `quotes` option.',
        type: 'choice',
    },
    shorelineWetSameLine: {
        category: 'Shoreline',
        default: true,
        description: 'Alias for `wetOnSameLine` option.',
        type: 'boolean',
    },
    wetOnSameLine: {
        category: 'Shoreline',
        default: true,
        description: 'Keep `.wet(...)` on the same line as the call it mixes.',
        type: 'boolean',
    },
};

function resolveQuoteOption(
    options: Record<string, unknown>,
): QuoteStyle | undefined {
    const raw = options.shorelineQuoteStyle ?? options.quotes;
    if (raw === 'single' || raw === 'double' || raw === 'backtick') {
        return raw;
    }
    return undefined;
}

export const shorelinePrettierPlugin: Plugin = {
    languages: [
        {
            extensions: ['.sl'],
            name: 'Shoreline',
            parsers: [SHORELINE_PARSER],
        },
    ],
    options: shorelinePrettierOptions,
    parsers: {
        [SHORELINE_PARSER]: {
            astFormat: 'estree',
            locEnd: (node: ShorelineNode) => node.end,
            locStart: (node: ShorelineNode) => node.start,
            parse(text: string, options: Record<string, unknown>) {
                const parsed = parseShoreline(text, { recover: false });
                const ast = normalizeForPrettier(
                    parsed.program as unknown as ShorelineNode,
                    text,
                );
                ast.comments = parsed.comments;
                const quoteStyle = resolveQuoteOption(options);
                if (quoteStyle) {
                    if (quoteStyle === 'single') {
                        options.singleQuote = true;
                    } else if (quoteStyle === 'double') {
                        options.singleQuote = false;
                    }
                    rewriteQuotes(ast, quoteStyle === 'backtick');
                }
                return ast;
            },
        },
    },
    printers: {
        estree: withInlineBindings(withWetChains(estreePrinter)),
    },
};

export const SHORELINE_PRETTIER_PLUGINS: Plugin[] = [
    prettierEstree as unknown as Plugin,
    shorelinePrettierPlugin,
];
