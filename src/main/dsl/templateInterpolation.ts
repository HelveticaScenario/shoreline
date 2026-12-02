/**
 * How template literals interpolate the patch's `const` bindings. When
 * `${root} e4 g4` interpolates a const string, the resolution records where
 * the const's value lands in the evaluated text and the span of the const's
 * own literal, so a highlight inside the evaluated pattern can be redirected
 * to the declaration. Consts whose initializer is itself a template resolve
 * recursively. A const number only advances the offsets: its source text is
 * not the text it prints, so nothing inside it can be redirected, nor inside
 * a const template that interpolates one.
 */
import {
    constInitializerOf,
    isIdentifier,
    isNode,
    signedNumericLiteral,
    stringLiteral,
    type Identifier,
    type Program,
    type ShorelineNode,
} from '@shoreline/lang';
import type {
    ResolvedInterpolation,
    SourceSpan,
} from '../../shared/dsl/spanTypes';

interface TemplateQuasi {
    value: { cooked?: string | null; raw: string };
}

function isInterpolatedTemplate(node: ShorelineNode): boolean {
    return (
        node.type === 'TemplateLiteral' &&
        Array.isArray(node.expressions) &&
        node.expressions.length > 0 &&
        Array.isArray(node.quasis)
    );
}

function quasiText(quasi: TemplateQuasi): string {
    return quasi.value.cooked ?? quasi.value.raw;
}

/** String, numeric (signed or not), template, array and object literals:
 *  the argument forms whose spans are recorded. */
export function isTrackableLiteral(node: ShorelineNode): boolean {
    return (
        stringLiteral(node, true) !== null ||
        signedNumericLiteral(node) !== null ||
        node.type === 'TemplateLiteral' ||
        node.type === 'ArrayExpression' ||
        node.type === 'ObjectExpression'
    );
}

export function spanOf(node: ShorelineNode): SourceSpan {
    return { end: node.end, start: node.start };
}

/** The literal the const an identifier refers to holds, or null when it
 *  refers to no const, or to one whose value is not a trackable literal. */
export function constLiteralOf(
    program: Program,
    id: Identifier,
): ShorelineNode | null {
    const init = constInitializerOf(program, id);
    return init && isTrackableLiteral(init) ? init : null;
}

/** Length of the string a literal evaluates to, or null when the source
 *  alone cannot tell. */
function evaluatedLength(
    node: ShorelineNode,
    program: Program,
    visited = new Set<string>(),
): number | null {
    const str = stringLiteral(node, true);
    if (str !== null) {
        return str.length;
    }
    const num = signedNumericLiteral(node);
    if (num !== null) {
        return String(num).length;
    }
    if (!isInterpolatedTemplate(node)) {
        return null;
    }
    const quasis = node.quasis as TemplateQuasi[];
    const expressions = node.expressions as ShorelineNode[];
    let total = quasiText(quasis[0]).length;
    for (let i = 0; i < expressions.length; i++) {
        const length = interpolatedLength(expressions[i], program, visited);
        if (length === null) {
            return null;
        }
        total += length + quasiText(quasis[i + 1]).length;
    }
    return total;
}

/** Length of what an interpolated expression evaluates to: a const literal
 *  (guarding circular references), or a literal written in place. */
function interpolatedLength(
    expr: ShorelineNode,
    program: Program,
    visited: Set<string>,
): number | null {
    if (isIdentifier(expr)) {
        const literal = constLiteralOf(program, expr);
        if (visited.has(expr.name) || !literal) {
            return null;
        }
        visited.add(expr.name);
        const length = evaluatedLength(literal, program, visited);
        visited.delete(expr.name);
        return length;
    }
    return evaluatedLength(expr, program, visited);
}

/**
 * Whether a position inside a const literal's evaluated text maps back into
 * the literal: a string does, a number does not, and a template does only
 * when every one of its interpolations redirects in turn.
 */
function redirectable(
    literal: ShorelineNode,
    nested: ResolvedInterpolation[] | null,
): boolean {
    if (signedNumericLiteral(literal) !== null) {
        return false;
    }
    if (!isInterpolatedTemplate(literal)) {
        return true;
    }
    const expressions = literal.expressions as ShorelineNode[];
    return nested?.length === expressions.length;
}

/**
 * The const interpolations of a template expression, each with where its
 * value starts in the evaluated text. Resolution stops at the first
 * interpolation whose length is unknown, since every later offset would be
 * wrong; the ones before it are kept. Null when nothing resolves.
 */
export function resolveInterpolations(
    node: ShorelineNode,
    program: Program,
): ResolvedInterpolation[] | null {
    if (!isInterpolatedTemplate(node)) {
        return null;
    }
    const quasis = node.quasis as TemplateQuasi[];
    const expressions = node.expressions as ShorelineNode[];
    const resolutions: ResolvedInterpolation[] = [];
    const settled = () => (resolutions.length > 0 ? resolutions : null);
    let offset = quasiText(quasis[0]).length;
    for (let i = 0; i < expressions.length; i++) {
        const expr = expressions[i];
        if (!isNode(expr)) {
            return settled();
        }
        if (isIdentifier(expr)) {
            const literal = constLiteralOf(program, expr);
            const length = literal ? evaluatedLength(literal, program) : null;
            if (!literal || length === null) {
                return settled();
            }
            const nested = resolveInterpolations(literal, program);
            if (redirectable(literal, nested)) {
                resolutions.push({
                    constLiteralSpan: spanOf(literal),
                    evaluatedLength: length,
                    evaluatedStart: offset,
                    nestedResolutions: nested ?? undefined,
                });
            }
            offset += length;
        } else {
            const length = interpolatedLength(expr, program, new Set());
            if (length === null) {
                return settled();
            }
            offset += length;
        }
        offset += quasiText(quasis[i + 1]).length;
    }
    return settled();
}
