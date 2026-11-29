/**
 * Shoreline as a Prettier language. Its parser reads a patch as the
 * TypeScript Prettier's babel-ts parser takes: each inline binding's `:=` as
 * `=`, column for column (see inlineBindings.ts), then marks those
 * assignments so they print as `:=` again, a typed binding with its type.
 * It also rewrites strings for the `quotes` option. Its printer is the estree
 * printer with each `.wet(...)` kept on its chained call's line.
 */
import ts from 'typescript';
import type { AstPath, Doc, Plugin, Printer } from 'prettier';
import * as prettierBabel from 'prettier/plugins/babel';
import * as prettierEstree from 'prettier/plugins/estree';
import {
    assignmentReading,
    type ReadOperator,
} from '../../../shared/dsl/inlineBindings';
import { quotesOption, rewriteQuotes } from './quoteStyle';
import { wetOnSameLineOption, withWetChains } from './wetChain';

interface Node {
    type: string;
    start: number;
    end: number;
    [key: string]: unknown;
}

/** The parser a patch is formatted with. */
export const SHORELINE_PARSER = 'shoreline';

/** Marks the type a binding's name is given, as the patch writes it. */
const BINDING_TYPE = 'shorelineBindingType';

const babelTs = prettierBabel.parsers['babel-ts'];
const estree = (prettierEstree as unknown as { printers: { estree: Printer } })
    .printers.estree;

function isNode(value: unknown): value is Node {
    return (
        typeof value === 'object' &&
        value !== null &&
        typeof (value as Node).type === 'string'
    );
}

/** Marks each assignment a `:=` reads as, in place. */
function markBindings(
    node: Node,
    byEquals: ReadonlyMap<number, ReadOperator>,
    source: string,
): void {
    if (node.type === 'AssignmentExpression' && node.operator === '=') {
        const left = node.left as Node;
        const right = node.right as Node;
        for (let at = left.end; at < right.start; at++) {
            const operator = byEquals.get(at);
            if (operator) {
                node.operator = ':=';
                if (operator.type) {
                    left[BINDING_TYPE] = source.slice(
                        operator.type.start,
                        operator.type.end,
                    );
                }
                break;
            }
        }
    }
    for (const [key, value] of Object.entries(node)) {
        if (key === 'loc' || key === 'comments' || key === 'tokens') {
            continue;
        }
        for (const child of Array.isArray(value) ? value : [value]) {
            if (isNode(child)) {
                markBindings(child, byEquals, source);
            }
        }
    }
}

/**
 * Whether a binding at `path` reads unbracketed: as an argument, an element
 * or a property's value, where nothing around it can take its operands.
 */
function standsAlone(path: AstPath<Node>): boolean {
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
        (parent.type === 'ObjectProperty' && parent.value === node)
    );
}

/** `doc` without the brackets Prettier puts around an assignment. */
function unbracketed(doc: Doc): Doc {
    return Array.isArray(doc) &&
        doc.length === 3 &&
        doc[0] === '(' &&
        doc[2] === ')'
        ? doc[1]
        : doc;
}

/** `printer`, printing each binding as its `:=` and type. */
function withInlineBindings(printer: Printer): Printer {
    return {
        ...printer,
        print(path, options, print, args) {
            const printed = printer.print(path, options, print, args);
            const node = path.node as Node;
            if (typeof node[BINDING_TYPE] === 'string') {
                return [printed, ': ', node[BINDING_TYPE]];
            }
            return node.type === 'AssignmentExpression' &&
                node.operator === ':=' &&
                standsAlone(path as AstPath<Node>)
                ? unbracketed(printed)
                : printed;
        },
    };
}

export const shorelinePlugin: Plugin = {
    languages: [
        {
            extensions: ['.sl'],
            name: 'Shoreline',
            parsers: [SHORELINE_PARSER],
        },
    ],
    options: { ...quotesOption, ...wetOnSameLineOption },
    parsers: {
        [SHORELINE_PARSER]: {
            ...babelTs,
            async parse(text, options) {
                const reading = assignmentReading(ts, text);
                const ast = (await babelTs.parse(
                    reading.text,
                    options,
                )) as Node;
                if (reading.operators.length > 0) {
                    markBindings(
                        ast,
                        new Map(reading.operators.map((o) => [o.equals, o])),
                        text,
                    );
                }
                rewriteQuotes(ast, options.quotes);
                return ast;
            },
        },
    },
    printers: {
        estree: withInlineBindings(withWetChains(estree)),
    },
};

/** The plugins a patch is formatted with, Shoreline's last. */
export const SHORELINE_PLUGINS = [
    prettierBabel,
    prettierEstree as Plugin,
    shorelinePlugin,
];
