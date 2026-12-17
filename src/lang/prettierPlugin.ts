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
import {
    BLOCK_EXPRESSION,
    RAW_PATTERN_QUOTE,
    TRACK,
} from './prettierShoreline';
import { toPrettierTree } from './prettierTree';
import { withWetChains } from './prettierWetChain';
import { requote } from './requote';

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

/** Statements that end in `}` or `;` and never merge with a following `(` under ASI. */
const BLOCK_OR_EMPTY_ENDED = new Set([
    'BlockStatement',
    'ClassDeclaration',
    'EmptyStatement',
    'ForInStatement',
    'ForOfStatement',
    'ForStatement',
    'FunctionDeclaration',
    'IfStatement',
    'SwitchStatement',
    'TryStatement',
    'TSEnumDeclaration',
    'TSInterfaceDeclaration',
    'TSModuleDeclaration',
    'WhileStatement',
    'WithStatement',
]);

function mayContinueIntoParen(stmt: OpenNode | undefined): boolean {
    if (!stmt) {
        return false;
    }
    if (stmt.type === 'LabeledStatement') {
        return mayContinueIntoParen(stmt.body as OpenNode | undefined);
    }
    return !BLOCK_OR_EMPTY_ENDED.has(stmt.type);
}

/** Whether `path` sits at the leftmost expression position of an enclosing target. */
function blockExpressionParens(path: AstPath<OpenNode>): {
    needsLeadingSemi: boolean;
    needsParens: boolean;
} {
    // Walk up through chains/binary/conditional/assignment/update where our node starts the expression.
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
            if (grand?.[BLOCK_EXPRESSION] === true) {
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
            const prev = index > 0 ? list![index - 1] : undefined;
            return {
                needsLeadingSemi: index > 0 && mayContinueIntoParen(prev),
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
            (parent.type === 'AssignmentExpression' && parent.left === child) ||
            (parent.type === 'UpdateExpression' &&
                !parent.prefix &&
                parent.argument === child) ||
            (parent.type === 'BinaryExpression' && parent.left === child) ||
            (parent.type === 'LogicalExpression' && parent.left === child) ||
            (parent.type === 'ConditionalExpression' &&
                parent.test === child) ||
            (parent.type === 'TSAsExpression' && parent.expression === child) ||
            (parent.type === 'TSInstantiationExpression' &&
                parent.expression === child) ||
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

/** Whether `path` is an object literal directly as a `.sl2` track body. */
function isSl2TrackObjectBody(
    path: AstPath<OpenNode>,
    options: Record<string, unknown>,
): boolean {
    if (resolvePrettierDialect(options) !== 'sl2') {
        return false;
    }
    const { grandparent, key, node, parent } = path;
    return (
        node.type === 'ObjectExpression' &&
        key === 'expression' &&
        parent?.type === 'ExpressionStatement' &&
        grandparent?.type === 'LabeledStatement' &&
        grandparent[TRACK] === true
    );
}

/** Inserts a trailing semicolon string before the closing `}` of a printed `BlockStatement` doc. */
function withTrailingEmptySemi(doc: Doc, semiText: string): Doc {
    if (Array.isArray(doc)) {
        const lastIdx = doc.length - 1;
        if (lastIdx >= 0 && doc[lastIdx] === '}') {
            return [...doc.slice(0, lastIdx), semiText, '}'];
        }
        if (lastIdx >= 0) {
            const updated = withTrailingEmptySemi(doc[lastIdx], semiText);
            if (updated !== doc[lastIdx]) {
                return [...doc.slice(0, lastIdx), updated];
            }
        }
        return doc;
    }
    if (typeof doc === 'string' && doc === '}') {
        return `${semiText}}`;
    }
    if (doc && typeof doc === 'object' && 'contents' in doc) {
        const inner = (doc as { contents: Doc }).contents;
        const updated = withTrailingEmptySemi(inner, semiText);
        return updated === inner ? doc : { ...doc, contents: updated };
    }
    return doc;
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
            if (node.type === 'BlockExpression') {
                const body = node.body as OpenNode[];
                const endsWithEmpty =
                    body.length > 0 && body.at(-1)?.type === 'EmptyStatement';
                node.type = 'BlockStatement';
                let printed: Doc;
                try {
                    printed = printer.print(path, options, print, args);
                } finally {
                    node.type = 'BlockExpression';
                }
                if (endsWithEmpty) {
                    const lastNonEmpty = body.findLast(
                        (s) => s.type !== 'EmptyStatement',
                    );
                    if (!lastNonEmpty) {
                        printed = '{ ; }';
                    } else if (lastNonEmpty.type === 'ExpressionStatement') {
                        printed = withTrailingEmptySemi(
                            printed,
                            options.semi ? ';' : ';;',
                        );
                    }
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
                isSl2TrackObjectBody(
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
