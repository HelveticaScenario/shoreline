import { isIdentifier, isNode, type ShorelineNode } from './ast';

/** The number that `node` is the literal of, or null. */
function numericLiteral(node: unknown): number | null {
    return isNode(node) &&
        node.type === 'Literal' &&
        typeof node.value === 'number'
        ? node.value
        : null;
}

/** Extracts a bare or negated numeric literal (`42`, `-3.5`; rejects unary `+`), or null. */
export function negatableNumber(
    node: ShorelineNode | null | undefined,
): number | null {
    if (node?.type === 'UnaryExpression' && node.operator === '-') {
        const value = numericLiteral(node.argument);
        return value === null ? null : -value;
    }
    return numericLiteral(node);
}

/** Extracts a signed numeric literal (`42`, `-3.5`, `+1`), or null. */
export function signedNumericLiteral(
    node: ShorelineNode | null | undefined,
): number | null {
    return node?.type === 'UnaryExpression' && node.operator === '+'
        ? numericLiteral(node.argument)
        : negatableNumber(node);
}

/** Extracts a boolean literal (`true` | `false`), or null. */
export function booleanLiteral(
    node: ShorelineNode | null | undefined,
): boolean | null {
    if (node && node.type === 'Literal' && typeof node.value === 'boolean') {
        return node.value;
    }
    return null;
}

/** The value of a string, or of a template that nothing is put in. */
export function stringLiteral(
    node: ShorelineNode | null | undefined,
): string | null {
    if (!node) {
        return null;
    }
    if (node.type === 'Literal' && typeof node.value === 'string') {
        return node.value;
    }
    if (node.type === 'TemplateLiteral' && node.expressions.length === 0) {
        const { cooked, raw } = node.quasis[0].value;
        return cooked ?? raw;
    }
    return null;
}

/** A string, or a number that is negated or not: a control takes no `+`. */
export function controlLiteral(node: ShorelineNode): number | string | null {
    return stringLiteral(node) ?? negatableNumber(node);
}

/** Whether `node` is a string or number whose text can be replaced. */
export function isRewritableLiteral(node: ShorelineNode): boolean {
    return stringLiteral(node) !== null || signedNumericLiteral(node) !== null;
}

/** The arguments of a call, less any that is missing from broken text. */
export function callArguments(call: ShorelineNode): ShorelineNode[] {
    return 'arguments' in call && Array.isArray(call.arguments)
        ? call.arguments.filter(isNode)
        : [];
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
