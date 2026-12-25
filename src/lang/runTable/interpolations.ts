/**
 * Where the values of fixed names land in the text a template gives, so a
 * highlight in `` $(`${root} e4`) `` can move to the literal `root` holds.
 *
 * A number takes up room but holds no highlight, since its source text need
 * not be the text it prints. Nor does a template with a number in it.
 */
import type { ShorelineNode } from '../ast';
import { signedNumericLiteral, stringLiteral } from '../astLiterals';
import type { Binding, ScopeIndex } from '../scope';
import { spanOf, type SourceSpan } from '../spans';
import { readLiteral, type ReadLiteral } from './literals';

/** Where the text of a template holds the text of a literal with a name. */
export interface ResolvedInterpolation {
    evaluatedStart: number;
    evaluatedLength: number;
    /** The literal in the patch, with its quotes. */
    constLiteralSpan: SourceSpan;
    /** The same for the literal, when it is a template too. */
    nestedResolutions?: ResolvedInterpolation[];
}

interface TemplateParts {
    /** One more than `values`: the text before, between and after them. */
    texts: string[];
    values: ShorelineNode[];
}

/** The parts of a template that has values in it. */
function templateParts(node: ShorelineNode): TemplateParts | null {
    return node.type === 'TemplateLiteral' && node.expressions.length > 0
        ? {
              texts: node.quasis.map(({ value }) => value.cooked ?? value.raw),
              values: node.expressions,
          }
        : null;
}

// A literal that others use many times over is read once, so that templates of
// templates cost what their text does, not what they print.
const knownLengths = new WeakMap<ShorelineNode, number | null>();
const knownParts = new WeakMap<ShorelineNode, ResolvedInterpolation[]>();

/** The length of the text `node` gives, or null when only a run can tell. */
function textLength(
    node: ShorelineNode,
    scopes: ScopeIndex,
    reading: readonly Binding[] = [],
): number | null {
    const read = readLiteral(node, scopes);
    if (!read || (read.binding && reading.includes(read.binding))) {
        return null;
    }
    const known = knownLengths.get(read.literal);
    if (known !== undefined) {
        return known;
    }
    const length = literalLength(read, scopes, reading);
    knownLengths.set(read.literal, length);
    return length;
}

function literalLength(
    { binding, literal }: ReadLiteral,
    scopes: ScopeIndex,
    reading: readonly Binding[],
): number | null {
    const text = stringLiteral(literal) ?? signedNumericLiteral(literal);
    if (text !== null) {
        return String(text).length;
    }
    const parts = templateParts(literal);
    if (!parts) {
        return null;
    }
    const inside = binding ? [...reading, binding] : reading;
    let total = parts.texts.join('').length;
    for (const value of parts.values) {
        const length = textLength(value, scopes, inside);
        if (length === null) {
            return null;
        }
        total += length;
    }
    return total;
}

/** Whether every position in the text `literal` gives has a place in it. */
function redirects(
    literal: ShorelineNode,
    nested: readonly ResolvedInterpolation[],
): boolean {
    return (
        signedNumericLiteral(literal) === null &&
        nested.length === (templateParts(literal)?.values.length ?? 0)
    );
}

/**
 * The named values of a template, each with where it starts in the text. Stops
 * at the first value of unknown length, since nothing after it can be placed.
 */
export function resolveInterpolations(
    node: ShorelineNode,
    scopes: ScopeIndex,
): ResolvedInterpolation[] {
    const parts = templateParts(node);
    if (!parts) {
        return [];
    }
    const known = knownParts.get(node);
    if (known) {
        return known;
    }
    const resolved: ResolvedInterpolation[] = [];
    let offset = parts.texts[0].length;
    for (const [i, value] of parts.values.entries()) {
        const read = readLiteral(value, scopes);
        const length = textLength(value, scopes);
        if (!read || length === null) {
            break;
        }
        const { literal, named } = read;
        if (named) {
            const nested = resolveInterpolations(literal, scopes);
            if (redirects(literal, nested)) {
                resolved.push({
                    constLiteralSpan: spanOf(literal),
                    evaluatedLength: length,
                    evaluatedStart: offset,
                    ...(nested.length > 0 && { nestedResolutions: nested }),
                });
            }
        }
        offset += length + parts.texts[i + 1].length;
    }
    knownParts.set(node, resolved);
    return resolved;
}
