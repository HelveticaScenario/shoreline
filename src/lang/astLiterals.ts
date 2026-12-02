import { isIdentifier, isNode, type Literal, type ShorelineNode } from './ast';

/** Extracts a signed numeric literal (`42`, `-3.5`, `+1`), or null. */
export function signedNumericLiteral(
    node: ShorelineNode | null | undefined,
): number | null {
    if (!node) {
        return null;
    }
    if (
        node.type === 'Literal' &&
        typeof (node as unknown as Literal).value === 'number'
    ) {
        return (node as unknown as Literal).value as number;
    }
    if (
        node.type === 'UnaryExpression' &&
        (node.operator === '-' || node.operator === '+') &&
        isNode(node.argument) &&
        node.argument.type === 'Literal' &&
        typeof (node.argument as unknown as Literal).value === 'number'
    ) {
        const val = (node.argument as unknown as Literal).value as number;
        return node.operator === '-' ? -val : val;
    }
    return null;
}

/** Extracts a bare or negated numeric literal (`42`, `-3.5`; rejects unary `+`), or null. */
export function negatableNumber(
    node: ShorelineNode | null | undefined,
): number | null {
    if (!node) {
        return null;
    }
    if (
        node.type === 'Literal' &&
        typeof (node as unknown as Literal).value === 'number'
    ) {
        return (node as unknown as Literal).value as number;
    }
    if (
        node.type === 'UnaryExpression' &&
        node.operator === '-' &&
        isNode(node.argument) &&
        node.argument.type === 'Literal' &&
        typeof (node.argument as unknown as Literal).value === 'number'
    ) {
        return -((node.argument as unknown as Literal).value as number);
    }
    return null;
}

/** Extracts a boolean literal (`true` | `false`), or null. */
export function booleanLiteral(
    node: ShorelineNode | null | undefined,
): boolean | null {
    if (
        node &&
        node.type === 'Literal' &&
        typeof (node as unknown as Literal).value === 'boolean'
    ) {
        return (node as unknown as Literal).value as boolean;
    }
    return null;
}

/** Extracts a string literal value (including simple no-substitution template literals if requested). */
export function stringLiteral(
    node: ShorelineNode | null | undefined,
    allowSimpleTemplate = false,
): string | null {
    if (!node) {
        return null;
    }
    if (
        node.type === 'Literal' &&
        typeof (node as unknown as Literal).value === 'string'
    ) {
        return (node as unknown as Literal).value as string;
    }
    if (
        allowSimpleTemplate &&
        node.type === 'TemplateLiteral' &&
        Array.isArray(node.expressions) &&
        node.expressions.length === 0 &&
        Array.isArray(node.quasis) &&
        node.quasis.length === 1
    ) {
        const quasi = node.quasis[0] as {
            value?: { cooked?: string; raw?: string };
        };
        return quasi.value?.cooked ?? quasi.value?.raw ?? null;
    }
    return null;
}

/** Returns the static property name of an object `Property` key (`foo`, `'foo'`, `123`), or null. */
export function propertyName(prop: ShorelineNode): string | null {
    if (
        prop.type !== 'Property' ||
        prop.computed === true ||
        !isNode(prop.key)
    ) {
        return null;
    }
    if (isIdentifier(prop.key)) {
        return prop.key.name;
    }
    if (prop.key.type === 'Literal') {
        const val = (prop.key as unknown as Literal).value;
        if (typeof val === 'string' || typeof val === 'number') {
            return String(val);
        }
    }
    return null;
}

/** Returns the dotted identifier chain of a callee (`$tr909.kick` -> `"$tr909.kick"`), or null. */
export function dottedName(
    node: ShorelineNode | null | undefined,
): string | null {
    if (!node) {
        return null;
    }
    if (isIdentifier(node)) {
        return node.name;
    }
    if (
        node.type === 'MemberExpression' &&
        node.computed === false &&
        isNode(node.object) &&
        isIdentifier(node.property)
    ) {
        const prefix = dottedName(node.object);
        return prefix ? `${prefix}.${node.property.name}` : null;
    }
    if (node.type === 'ChainExpression' && isNode(node.expression)) {
        return dottedName(node.expression);
    }
    return null;
}

/** True when `node` is a tagged pattern template `` $`...` ``. */
export function isPatternTag(node: ShorelineNode | null | undefined): boolean {
    return (
        !!node &&
        node.type === 'TaggedTemplateExpression' &&
        isIdentifier(node.tag) &&
        node.tag.name === '$'
    );
}

/** Unwraps `ChainExpression` or TS assertion wrappers if present. */
export function unwrapExpression(node: ShorelineNode): ShorelineNode {
    let cur = node;
    while (
        (cur.type === 'ChainExpression' && isNode(cur.expression)) ||
        (cur.type === 'TSAsExpression' && isNode(cur.expression)) ||
        (cur.type === 'TSSatisfiesExpression' && isNode(cur.expression))
    ) {
        cur = cur.expression;
    }
    return cur;
}
