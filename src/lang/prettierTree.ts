/**
 * Turns a Shoreline tree into the typescript-estree tree Prettier's estree
 * printer reads.
 */
import {
    isBlockExpression,
    isInlineBindingExpression,
    isInvalidPatternQuote,
    isTrackStatement,
    isValueBindingReference,
    isValueBindingStatement,
} from './ast';
import { blankComments, isCastArrow } from './castArrow';
import { writtenNameEnd } from './nodeQueries';
import { isOpenNode, openNode, type OpenNode } from './nodeBase';
import type { ParseResult } from './parser';
import { identifier, make, type TreeSource } from './prettierNodes';
import {
    blockExpression,
    inlineBinding,
    keepBrackets,
    patternQuote,
    trackStatement,
    valueBindingReference,
    valueBindingStatement,
} from './prettierShoreline';
import { replaceChildren } from './replaceChildren';

type Adapter = (
    node: OpenNode,
    source: TreeSource,
    parent: OpenNode | null,
) => OpenNode;

function rename(node: OpenNode, from: string, to: string): void {
    if (from in node) {
        node[to] = node[from];
        delete node[from];
    }
}

const signature: Adapter = (node) => {
    rename(node, 'parameters', 'params');
    rename(node, 'typeAnnotation', 'returnType');
    return node;
};

/** A union or intersection of one type, written with a leading operator, is that type. */
const typeList: Adapter = (node) => {
    const types = node.types as OpenNode[];
    return types.length === 1 ? types[0] : node;
};

/**
 * `a.b`, the start of a `namespace a.b.c`, is a module whose body is the
 * module `b.c`; Prettier reads one module with a qualified name.
 */
const moduleDeclaration: Adapter = (node, { code }, parent) => {
    if (parent?.type === 'TSModuleDeclaration') {
        return node;
    }
    let body = node.body as OpenNode | undefined;
    let id = node.id as OpenNode;
    while (body?.type === 'TSModuleDeclaration') {
        const right = body.id as OpenNode;
        id = make(
            'TSQualifiedName',
            { end: right.end, start: id.start },
            {
                left: id,
                right,
            },
        );
        body = body.body as OpenNode | undefined;
    }
    const keywords = code.slice(node.start, id.start).trim().split(/\s+/);
    node.body = body;
    node.id = id;
    node.kind = node.global ? 'global' : keywords.at(-1);
    return node;
};

/** `base?.<T>()` marks `base` optional too, whether or not it is. */
function unmarkOptionalBase(node: OpenNode, { code }: TreeSource): void {
    const base = node.callee as OpenNode;
    const inner = (base.object ?? base.callee) as OpenNode | undefined;
    if (inner) {
        const end = inner.extra?.parenEnd ?? inner.end;
        base.optional = code.slice(end).trimStart().startsWith('?.');
    } else {
        delete base.optional;
    }
}

const callExpression: Adapter = (node, source) => {
    if (node.optional && node.typeArguments) {
        unmarkOptionalBase(node, source);
    }
    return node;
};

/** The cast `<T>(x => x)`, which has a type where an arrow has parameters. */
const arrowFunction: Adapter = (node, { code }) => {
    if (!isCastArrow(node, code)) {
        return node;
    }
    const { extra, typeParameters, ...arrow } = node;
    const list = typeParameters as OpenNode;
    const [type] = list.params as OpenNode[];
    const [bracket] = /^\s*\(\s*/.exec(code.slice(list.end))!;
    return make(
        'TSTypeAssertion',
        { end: code.indexOf(')', node.end) + 1, start: list.start },
        {
            expression: { ...arrow, start: list.end + bracket.length },
            extra,
            typeAnnotation: make('TSTypeReference', type, {
                typeName: type.name,
            }),
        },
    );
};

const classHeritage: Adapter = (node) => {
    rename(node, 'superTypeParameters', 'superTypeArguments');
    const superClass = node.superClass as OpenNode | null;
    // `extends A<T>` before a line break parses as the expression `A<T>`.
    if (superClass?.type === 'TSInstantiationExpression') {
        node.superClass = superClass.expression;
        node.superTypeArguments = superClass.typeArguments;
    }
    return node;
};

const classMember: Adapter = (node) => {
    if (node.accessor) {
        node.type = node.abstract
            ? 'TSAbstractAccessorProperty'
            : 'AccessorProperty';
    } else if (node.abstract) {
        node.type =
            node.type === 'MethodDefinition'
                ? 'TSAbstractMethodDefinition'
                : 'TSAbstractPropertyDefinition';
    }
    if (node.type.endsWith('MethodDefinition') && isOpenNode(node.value)) {
        const { typeParameters, value } = node;
        if (typeParameters) {
            value.typeParameters = typeParameters;
            delete node.typeParameters;
        }
        if (!value.body) {
            value.type = 'TSEmptyBodyFunctionExpression';
        }
    }
    return node;
};

const isBalanced = (node: OpenNode): boolean =>
    (node.right as OpenNode).type !== 'LogicalExpression' ||
    (node.right as OpenNode).operator !== node.operator;

/** `a && (b && c)` as `(a && b) && c`, which prints without parentheses. */
const logicalExpression: Adapter = (node, source, parent) => {
    if (isBalanced(node)) {
        return node;
    }
    const left = node.left as OpenNode;
    const right = node.right as OpenNode;
    const start = make(
        'LogicalExpression',
        { end: (right.left as OpenNode).end, start: left.start },
        { left, operator: node.operator, right: right.left },
    );
    return logicalExpression(
        make('LogicalExpression', node, {
            left: logicalExpression(start, source, parent),
            operator: node.operator,
            right: right.right,
        }),
        source,
        parent,
    );
};

/** The name after `extends` or `implements`, read as a value's name is. */
function heritageName(name: OpenNode): OpenNode {
    return name.type === 'TSQualifiedName'
        ? make('MemberExpression', name, {
              computed: false,
              object: heritageName(name.left as OpenNode),
              optional: false,
              property: name.right,
          })
        : name;
}

/** A name keeps the escapes it is written with. */
const writtenName: Adapter = (node, { code }) => {
    if (code.slice(node.start, node.end).includes('\\')) {
        node.name = code.slice(node.start, writtenNameEnd(code, node.start));
    }
    return node;
};

const typeParameter: Adapter = (node, { code }) => {
    if (typeof node.name === 'string') {
        const modifiers = /^(?:(?:const|in|out)\s+)*/.exec(
            code.slice(node.start, node.end),
        )!;
        node.name = identifier(node.name, node.start + modifiers[0].length);
    }
    return node;
};

const ADAPTERS: Readonly<Record<string, Adapter>> = {
    ArrowFunctionExpression: arrowFunction,
    CallExpression: callExpression,
    ClassDeclaration: classHeritage,
    ClassExpression: classHeritage,
    ExpressionStatement: (node) => {
        node.expression = keepBrackets(node.expression as OpenNode);
        return node;
    },
    Identifier: writtenName,
    ImportExpression: (node) => {
        const [options] = (node.arguments as OpenNode[]) ?? [];
        delete node.arguments;
        return options ? { ...node, options } : node;
    },
    LogicalExpression: logicalExpression,
    MethodDefinition: classMember,
    ParenthesizedExpression: (node) => node.expression as OpenNode,
    PropertyDefinition: classMember,
    TSCallSignatureDeclaration: signature,
    TSConstructSignatureDeclaration: signature,
    TSConstructorType: signature,
    TSEnumDeclaration: ({ members, ...node }) => {
        const id = node.id as OpenNode;
        return {
            ...node,
            body: make(
                'TSEnumBody',
                { end: node.end, start: id.end },
                {
                    members,
                },
            ),
        };
    },
    TSExpressionWithTypeArguments: (node, _source, parent) => {
        rename(node, 'typeParameters', 'typeArguments');
        node.expression = heritageName(node.expression as OpenNode);
        node.type =
            parent?.type === 'TSInterfaceDeclaration'
                ? 'TSInterfaceHeritage'
                : 'TSClassImplements';
        return node;
    },
    TSFunctionType: signature,
    TSImportEqualsDeclaration: (node) =>
        node.isExport
            ? make('ExportNamedDeclaration', node, {
                  attributes: [],
                  declaration: node,
                  exportKind: node.importKind,
                  source: null,
                  specifiers: [],
              })
            : node,
    TSImportType: (node) => {
        rename(node, 'argument', 'source');
        return node;
    },
    TSIntersectionType: typeList,
    TSLiteralType: (node) => {
        const literal = node.literal as OpenNode;
        return literal.type === 'TemplateLiteral'
            ? make('TSTemplateLiteralType', literal, {
                  quasis: literal.quasis,
                  types: literal.expressions,
              })
            : node;
    },
    TSMappedType: (node) => {
        const { constraint, name } = node.typeParameter as OpenNode;
        delete node.typeParameter;
        return { ...node, constraint, key: name };
    },
    TSMethodSignature: signature,
    TSModuleDeclaration: moduleDeclaration,
    TSParameterProperty: (node) => {
        const parameter = node.parameter as OpenNode;
        const { decorators } = parameter;
        delete parameter.decorators;
        return { ...node, decorators };
    },
    TSParenthesizedType: (node) => node.typeAnnotation as OpenNode,
    TSTypeCastExpression: (node) => {
        node.start = (node.expression as OpenNode).start;
        return node;
    },
    TSTypeParameter: typeParameter,
    TSUnionType: typeList,
};

function adaptOne(
    node: OpenNode,
    source: TreeSource,
    parent: OpenNode | null,
): OpenNode {
    if (isTrackStatement(node)) {
        return trackStatement(node);
    }
    if (isValueBindingStatement(node)) {
        return valueBindingStatement(node);
    }
    if (isValueBindingReference(node)) {
        return valueBindingReference(node);
    }
    if (isBlockExpression(node)) {
        return blockExpression(node);
    }
    if (isInlineBindingExpression(node)) {
        return inlineBinding(node);
    }
    if (isInvalidPatternQuote(node)) {
        return patternQuote(node, source);
    }
    return ADAPTERS[node.type]?.(node, source, parent) ?? node;
}

/** Statements and class members Prettier reads without their semicolon. */
const SEMICOLON_TYPES = new Set([
    'AccessorProperty',
    'DoWhileStatement',
    'ExportAllDeclaration',
    'ExportDefaultDeclaration',
    'ExportNamedDeclaration',
    'ExpressionStatement',
    'ImportDeclaration',
    'PropertyDefinition',
    'ReturnStatement',
    'ThrowStatement',
    'TSAbstractAccessorProperty',
    'TSAbstractPropertyDefinition',
]);

function adapt(
    node: OpenNode,
    source: TreeSource,
    parent: OpenNode | null,
): OpenNode {
    replaceChildren(node, (child) => adapt(child, source, node));
    const adapted = adaptOne(node, source, parent);
    adapted.range = [adapted.start, adapted.end];
    if (
        SEMICOLON_TYPES.has(adapted.type) &&
        source.code[adapted.end - 1] === ';'
    ) {
        const content = source.code.slice(adapted.start, adapted.end - 1);
        adapted.__contentEnd = adapted.start + content.trimEnd().length;
    }
    return adapted;
}

/** The tree to print for `parsed`, which it takes apart. */
export function toPrettierTree({
    comments,
    program,
    source,
}: ParseResult): OpenNode {
    const tree = adapt(
        openNode(program),
        { code: blankComments(source, comments), text: source },
        null,
    );
    tree.comments = comments;
    return tree;
}
