/** Questions about one node that many readers of a patch ask. */
import {
    isIdentifier,
    isInlineBindingExpression,
    isNode,
    type ClassNode,
    type FunctionNode,
    type Identifier,
    type ShorelineNode,
    type TSTypeParameter,
} from './ast';
import { stringLiteral } from './astLiterals';
import { openNode } from './nodeBase';
import { walkAst, type AncestorStep } from './walk';

export const FUNCTION_TYPES: ReadonlySet<string> = new Set([
    'FunctionDeclaration',
    'FunctionExpression',
    'ArrowFunctionExpression',
]);

export const LOOP_TYPES: ReadonlySet<string> = new Set([
    'ForStatement',
    'ForInStatement',
    'ForOfStatement',
    'WhileStatement',
    'DoWhileStatement',
]);

/** Type assertions. */
export const CASTS: ReadonlySet<string> = new Set([
    'TSAsExpression',
    'TSNonNullExpression',
    'TSSatisfiesExpression',
    'TSTypeAssertion',
]);

/** TypeScript nodes whose value is that of their `expression`. */
export const VALUE_WRAPPERS: ReadonlySet<string> = new Set([
    ...CASTS,
    'TSInstantiationExpression',
]);

/** TypeScript nodes that hold code that runs, beside those that wrap a value. */
const RUNNING_TYPES = new Set([
    'TSEnumDeclaration',
    'TSEnumMember',
    'TSExportAssignment',
    'TSModuleBlock',
    'TSModuleDeclaration',
    'TSParameterProperty',
]);

const CLASSES = new Set(['ClassDeclaration', 'ClassExpression']);

/** Declarations that name a type with their `id`. */
const TYPE_DECLARATIONS = new Set([
    ...CLASSES,
    'TSEnumDeclaration',
    'TSImportEqualsDeclaration',
    'TSInterfaceDeclaration',
    'TSTypeAliasDeclaration',
]);

/** Each kind of node that holds a list of statements, and the key of the list. */
const STATEMENT_LISTS: ReadonlyMap<string, string> = new Map([
    ['BlockExpression', 'body'],
    ['BlockStatement', 'body'],
    ['Program', 'body'],
    ['StaticBlock', 'body'],
    ['SwitchCase', 'consequent'],
    ['TSModuleBlock', 'body'],
]);

/** A pattern, for a `u` regular expression, of a character of a name. */
export const NAME_PART = String.raw`[\p{ID_Continue}$\u200c\u200d]`;

const WRITTEN_NAME = new RegExp(
    String.raw`(?:\\u(?:\{[^}]*\}|.{4})|${NAME_PART})+`,
    'uy',
);

const SHORT_CIRCUIT_ASSIGNMENT = /^(?:&&|\|\||\?\?)=$/;

/** Whether `node` is part of a type, or declares one, so that none of it runs. */
export function isTypeNode({ type }: ShorelineNode): boolean {
    return (
        type.startsWith('TS') &&
        !VALUE_WRAPPERS.has(type) &&
        !RUNNING_TYPES.has(type)
    );
}

export function isFunction(node: ShorelineNode): node is FunctionNode {
    return FUNCTION_TYPES.has(node.type);
}

/** Whether `node` is a destructuring pattern. */
export function isPattern({ type }: ShorelineNode): boolean {
    return type === 'ArrayPattern' || type === 'ObjectPattern';
}

export function isClass(node: ShorelineNode): node is ClassNode {
    return CLASSES.has(node.type);
}

/** Whether the code under `childKey` of `node` is one of its statements. */
export function isListed({ childKey, node }: AncestorStep): boolean {
    return STATEMENT_LISTS.get(node.type) === childKey;
}

/** The statements of a node that holds a list of them, or null. */
export function listedStatements(node: ShorelineNode): ShorelineNode[] | null {
    const list = openNode(node)[STATEMENT_LISTS.get(node.type) ?? ''];
    return Array.isArray(list) ? list.filter(isNode) : null;
}

/** The type that `node` declares, as its name's node, or null for none. */
function declaredType(
    node: ShorelineNode,
): Identifier | TSTypeParameter | null {
    if (node.type === 'TSTypeParameter') {
        return node;
    }
    return TYPE_DECLARATIONS.has(node.type) &&
        'id' in node &&
        isIdentifier(node.id)
        ? node.id
        : null;
}

/** The types that the code in `root` declares, as their names' nodes. */
export function declaredTypes(
    root: ShorelineNode,
): (Identifier | TSTypeParameter)[] {
    const types: (Identifier | TSTypeParameter)[] = [];
    walkAst(root, (node) => {
        const type = declaredType(node);
        if (type) {
            types.push(type);
        }
    });
    return types;
}

/** Whether `node` declares something, or binds it, by the name `name`. */
export function isNamedBy(
    node: ShorelineNode | null,
    name: ShorelineNode,
): boolean {
    return !!node && 'id' in node && node.id === name;
}

/** Where the name that starts at `start` ends, with any escapes it is written with. */
export function writtenNameEnd(source: string, start: number): number {
    WRITTEN_NAME.lastIndex = start;
    return start + (WRITTEN_NAME.exec(source)?.[0].length ?? 0);
}

/** The type in an annotation, which is its `: type`. */
export function writtenType(
    annotation: ShorelineNode | null | undefined,
): ShorelineNode | null {
    return annotation?.type === 'TSTypeAnnotation'
        ? annotation.typeAnnotation
        : null;
}

/** Whether `node` is an assignment that may leave its right side unread. */
export function isShortCircuitAssignment(node: ShorelineNode): boolean {
    return (
        node.type === 'AssignmentExpression' &&
        SHORT_CIRCUIT_ASSIGNMENT.test(node.operator)
    );
}

/** What the call or member `node` is made on, or null for anything else. */
export function linkBefore(node: ShorelineNode): ShorelineNode | null {
    if (node.type === 'CallExpression') {
        return node.callee;
    }
    return node.type === 'MemberExpression' ? node.object : null;
}

/** Whether `node` is a link of an optional chain at or after its first `?.`. */
export function followsOptionalLink(node: ShorelineNode): boolean {
    let link: ShorelineNode | null = node;
    while (link) {
        if ('optional' in link && link.optional === true) {
            return true;
        }
        link =
            link.type === 'TSNonNullExpression'
                ? link.expression
                : linkBefore(link);
    }
    return false;
}

/** The fixed name a key is written as, or null when it is worked out. */
export function keyName(key: unknown, computed: unknown): string | null {
    if (!isNode(key)) {
        return null;
    }
    if (key.type === 'PrivateIdentifier') {
        return `#${key.name}`;
    }
    if (isIdentifier(key)) {
        return computed === true ? null : key.name;
    }
    return key.type === 'Literal' ? String(key.value) : stringLiteral(key);
}

/** The name of the property `prop` of an object, or null if it is computed. */
export function propertyName(prop: ShorelineNode): string | null {
    return prop.type === 'Property' && !prop.computed
        ? keyName(prop.key, false)
        : null;
}

/** The fixed name of the member `node` reads, or null when it is worked out. */
export function memberName(node: ShorelineNode): string | null {
    return node.type === 'MemberExpression'
        ? keyName(node.property, node.computed)
        : null;
}

/** A member written as `object.name`. */
export interface DotMember {
    object: ShorelineNode;
    name: string;
}

/** The parts of `object.name`, or null for any other expression. */
export function dotMember(node: ShorelineNode): DotMember | null {
    return node.type === 'MemberExpression' &&
        !node.computed &&
        isIdentifier(node.property)
        ? { name: node.property.name, object: node.object }
        : null;
}

/** The expression under any cast, type arguments or `?.` chain around `node`. */
export function unwrapAssertions(node: ShorelineNode): ShorelineNode {
    const inner =
        (VALUE_WRAPPERS.has(node.type) || node.type === 'ChainExpression') &&
        'expression' in node
            ? node.expression
            : null;
    return isNode(inner) ? unwrapAssertions(inner) : node;
}

/**
 * The expression that gives `node` its value, under any cast, type arguments,
 * `?.` chain or `:=` name.
 */
export function unwrapExpression(node: ShorelineNode): ShorelineNode {
    const value = unwrapAssertions(node);
    return isInlineBindingExpression(value)
        ? unwrapExpression(value.right)
        : value;
}

/** The expressions whose value `node` can have, under casts. */
export function resultsOf(node: ShorelineNode): ShorelineNode[] {
    const value = unwrapAssertions(node);
    switch (value.type) {
        case 'BlockExpression': {
            const last = value.body.at(-1);
            return last?.type === 'ExpressionStatement'
                ? resultsOf(last.expression)
                : [];
        }
        case 'ConditionalExpression':
            return [value.consequent, value.alternate].flatMap(resultsOf);
        case 'LogicalExpression':
            return [value.left, value.right].flatMap(resultsOf);
        case 'SequenceExpression':
            return value.expressions.slice(-1).flatMap(resultsOf);
        default:
            return [value];
    }
}

/** What a list or object literal holds, or null for any other node. */
export function literalParts(node: ShorelineNode): ShorelineNode[] | null {
    if (node.type === 'ArrayExpression') {
        return node.elements.filter(isNode);
    }
    return node.type === 'ObjectExpression'
        ? node.properties.map((part) =>
              part.type === 'Property' ? part.value : part,
          )
        : null;
}

/** The values that `fn`, a function, returns. */
export function returnedValues({ body }: FunctionNode): ShorelineNode[] {
    if (!isNode(body)) {
        return [];
    }
    if (body.type !== 'BlockStatement') {
        return [body];
    }
    const values: ShorelineNode[] = [];
    walkAst(body, (node) => {
        if (node.type === 'ReturnStatement' && isNode(node.argument)) {
            values.push(node.argument);
        }
        return !isFunction(node);
    });
    return values;
}
