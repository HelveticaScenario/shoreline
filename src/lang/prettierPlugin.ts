/**
 * Prettier plugin for Shoreline: parses with `@shoreline/lang` and prints with
 * Prettier's estree printer.
 */
import type { AstPath, Doc, Plugin, Printer, SupportOptions } from 'prettier';
import * as prettierEstree from 'prettier/plugins/estree';
import type { QuoteStyle } from '../shared/ipcTypes';
import { dialectForPath, type PatchDialect } from './dialect';
import type { OpenNode } from './nodeBase';
import { parseShoreline } from './parser';
import { nodeEnd, nodeStart } from './prettierLocations';
import { RAW_PATTERN_QUOTE, TRACK, VALUE_BINDING } from './prettierShoreline';
import { toPrettierTree } from './prettierTree';
import { withWetChains } from './prettierWetChain';
import { requote } from './requote';
import { valueBindingNameError } from './trackLabels';

export const SHORELINE_PARSER = 'shoreline';
export { sameProgram } from './sameProgram';
export type { QuoteStyle };

const estreePrinter = (
    prettierEstree as unknown as { printers: { estree: Printer } }
).printers.estree;

function standsAlone(path: AstPath<OpenNode>): boolean {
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
        parent.type === 'ParenthesizedExpression' ||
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

/** `a: 1, b`, which is a label, where `a: (1, b)` is a track. */
function isLabelledSequence(path: AstPath<OpenNode>): boolean {
    const { grandparent, key, node, parent } = path;
    return (
        node.type === 'SequenceExpression' &&
        key === 'expression' &&
        parent?.type === 'ExpressionStatement' &&
        grandparent?.type === 'LabeledStatement' &&
        grandparent[TRACK] !== true
    );
}

function isArgumentBinding(path: AstPath<OpenNode>): boolean {
    const { node } = path;
    return (
        node.type === 'AssignmentExpression' &&
        node.operator === ':=' &&
        standsAlone(path)
    );
}

/** `a: T` as a value, which parses though a patch that holds it cannot run. */
function printTypeCast(
    path: AstPath<OpenNode>,
    print: (key: string) => Doc,
): Doc {
    const printed = [print('expression'), print('typeAnnotation')];
    const isPropertyValue = path.parent?.type === 'Property';
    return (standsAlone(path) && !isPropertyValue) || path.key === 'left'
        ? printed
        : ['(', printed, ')'];
}

/** Whether `path` sits at the leftmost expression position of an enclosing target. */
function blockExpressionParens(path: AstPath<OpenNode>): {
    needsLeadingSemi: boolean;
    needsParens: boolean;
} {
    // Walk up through chains/binary/conditional/update where our node starts the expression.
    let child = path.node;
    let level = 0;
    while (true) {
        const parent = path.getParentNode(level);
        if (!parent) {
            return { needsLeadingSemi: false, needsParens: false };
        }
        if (
            parent.type === 'ArrowFunctionExpression' &&
            parent.body === child
        ) {
            return { needsLeadingSemi: false, needsParens: true };
        }
        if (
            parent.type === 'ExpressionStatement' &&
            parent.expression === child
        ) {
            const grand = path.getParentNode(level + 1);
            if (grand?.type === 'LabeledStatement' && grand[TRACK] === true) {
                return { needsLeadingSemi: false, needsParens: false };
            }
            if (grand?.type === 'BlockExpression') {
                return { needsLeadingSemi: false, needsParens: false };
            }
            const list =
                grand?.type === 'BlockStatement' ||
                grand?.type === 'Program' ||
                grand?.type === 'StaticBlock'
                    ? (grand.body as OpenNode[] | undefined)
                    : grand?.type === 'SwitchCase'
                      ? (grand.consequent as OpenNode[] | undefined)
                      : undefined;
            const index = list ? list.indexOf(parent) : -1;
            return {
                needsLeadingSemi: index > 0,
                needsParens: true,
            };
        }
        const isLeftmost =
            (parent.type === 'MemberExpression' && parent.object === child) ||
            (parent.type === 'CallExpression' && parent.callee === child) ||
            (parent.type === 'OptionalCallExpression' &&
                parent.callee === child) ||
            (parent.type === 'OptionalMemberExpression' &&
                parent.object === child) ||
            (parent.type === 'ChainExpression' &&
                parent.expression === child) ||
            (parent.type === 'TaggedTemplateExpression' &&
                parent.tag === child) ||
            (parent.type === 'BinaryExpression' && parent.left === child) ||
            (parent.type === 'LogicalExpression' && parent.left === child) ||
            (parent.type === 'ConditionalExpression' &&
                parent.test === child) ||
            (parent.type === 'TSAsExpression' && parent.expression === child) ||
            (parent.type === 'TSSatisfiesExpression' &&
                parent.expression === child) ||
            (parent.type === 'TSNonNullExpression' &&
                parent.expression === child) ||
            (parent.type === 'SequenceExpression' &&
                (parent.expressions as OpenNode[])[0] === child);
        if (!isLeftmost) {
            return { needsLeadingSemi: false, needsParens: false };
        }
        child = parent;
        level++;
    }
}

/**
 * Whether Prettier printing `node` directly after `~` in `.sl2` would start
 * with a valid value-binding identifier (causing `~` + `node` to re-parse as a
 * `ValueBindingReference` instead of a bitwise-NOT `UnaryExpression`).
 */
function startsWithValueBindingIdent(node: OpenNode | undefined): boolean {
    let cur = node;
    while (cur) {
        if (cur.type === 'Identifier') {
            return (
                typeof cur.name === 'string' &&
                !cur.name.startsWith('~') &&
                valueBindingNameError(cur.name) === null
            );
        }
        if (
            cur.type === 'MemberExpression' ||
            cur.type === 'OptionalMemberExpression'
        ) {
            cur = cur.object as OpenNode | undefined;
        } else if (
            cur.type === 'CallExpression' ||
            cur.type === 'OptionalCallExpression'
        ) {
            cur = cur.callee as OpenNode | undefined;
        } else if (cur.type === 'TaggedTemplateExpression') {
            cur = cur.tag as OpenNode | undefined;
        } else if (
            cur.type === 'ChainExpression' ||
            cur.type === 'ParenthesizedExpression' ||
            cur.type === 'TSNonNullExpression' ||
            cur.type === 'TSInstantiationExpression'
        ) {
            cur = cur.expression as OpenNode | undefined;
        } else if (cur.type === 'UpdateExpression' && !cur.prefix) {
            cur = cur.argument as OpenNode | undefined;
        } else {
            return false;
        }
    }
    return false;
}

/** Whether `path` is an object/function/class directly as a `.sl2` label binding body. */
function isSl2BindingBody(
    path: AstPath<OpenNode>,
    options: Record<string, unknown>,
): boolean {
    if (resolvePrettierDialect(options) !== 'sl2') {
        return false;
    }
    const { grandparent, key, node, parent } = path;
    if (
        key !== 'expression' ||
        parent?.type !== 'ExpressionStatement' ||
        grandparent?.type !== 'LabeledStatement' ||
        grandparent[TRACK] !== true
    ) {
        return false;
    }
    if (node.type === 'ObjectExpression') {
        return true;
    }
    return (
        grandparent[VALUE_BINDING] === true &&
        (node.type === 'FunctionExpression' || node.type === 'ClassExpression')
    );
}

function withShorelineSyntax(printer: Printer): Printer {
    return {
        ...printer,
        getVisitorKeys: (node, keys) => {
            if (node.type === 'TSTypeCastExpression') {
                return ['expression', 'typeAnnotation'];
            }
            if (node.type === 'BlockExpression') {
                return ['body', 'directives'];
            }
            return printer.getVisitorKeys!(node, keys);
        },
        print(path, options, print, args) {
            const node = path.node as OpenNode;
            const patternQuote = node[RAW_PATTERN_QUOTE];
            if (typeof patternQuote === 'string') {
                return patternQuote;
            }
            if (node.type === 'TSTypeCastExpression') {
                return printTypeCast(path, print);
            }
            if (
                node.type === 'UnaryExpression' &&
                node.operator === '~' &&
                resolvePrettierDialect(
                    options as unknown as Record<string, unknown>,
                ) === 'sl2' &&
                startsWithValueBindingIdent(
                    node.argument as OpenNode | undefined,
                )
            ) {
                return ['~ ', print('argument')];
            }
            if (node.type === 'BlockExpression') {
                node.type = 'BlockStatement';
                let printed: Doc;
                try {
                    printed = printer.print(path, options, print, args);
                } finally {
                    node.type = 'BlockExpression';
                }
                const { needsLeadingSemi, needsParens } =
                    blockExpressionParens(path);
                if (!needsParens) {
                    return printed;
                }
                return needsLeadingSemi && !options.semi
                    ? [';(', printed, ')']
                    : ['(', printed, ')'];
            }
            const printed = printer.print(path, options, print, args);
            return isArgumentBinding(path) ||
                isLabelledSequence(path) ||
                isSl2BindingBody(
                    path,
                    options as unknown as Record<string, unknown>,
                )
                ? unbracketed(printed)
                : printed;
        },
    };
}

function resolvePrettierDialect(
    options: Record<string, unknown>,
): PatchDialect {
    if (options.dialect === 'sl2' || options.dialect === 'sl') {
        return options.dialect;
    }
    if (typeof options.filepath === 'string') {
        return dialectForPath(options.filepath);
    }
    return 'sl';
}

const shorelinePrettierOptions: SupportOptions = {
    dialect: {
        category: 'Shoreline',
        choices: [
            { description: 'Infer from filepath (.sl / .sl2)', value: 'auto' },
            { description: 'Shoreline (.sl)', value: 'sl' },
            { description: 'Shoreline v2 (.sl2)', value: 'sl2' },
        ],
        default: 'auto',
        description: 'Shoreline language dialect.',
        type: 'choice',
    },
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
    wetOnSameLine: {
        category: 'Shoreline',
        default: true,
        description: 'Keep `.wet(...)` on the same line as the call it mixes.',
        type: 'boolean',
    },
};

const shorelinePrettierPlugin: Plugin = {
    languages: [
        {
            extensions: ['.sl', '.sl2'],
            name: 'Shoreline',
            parsers: [SHORELINE_PARSER],
        },
    ],
    options: shorelinePrettierOptions,
    parsers: {
        [SHORELINE_PARSER]: {
            astFormat: 'estree',
            locEnd: nodeEnd,
            locStart: nodeStart,
            parse(text: string, options: Record<string, unknown>) {
                const dialect = resolvePrettierDialect(options);
                const parsed = parseShoreline(text, {
                    cache: false,
                    dialect,
                    recover: false,
                });
                // The printer keeps TypeScript's rules for quoting names.
                options.parser = 'typescript';
                options.singleQuote = options.quotes !== 'double';
                return toPrettierTree(parsed);
            },
            preprocess: (text: string, options: Record<string, unknown>) =>
                requote(
                    text,
                    options.quotes as QuoteStyle,
                    resolvePrettierDialect(options),
                ),
        },
    },
    printers: {
        estree: withShorelineSyntax(withWetChains(estreePrinter)),
    },
};

export const SHORELINE_PRETTIER_PLUGINS: Plugin[] = [
    prettierEstree as unknown as Plugin,
    shorelinePrettierPlugin,
];
