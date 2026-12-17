/**
 * Where the text a pattern literal gives sits in the patch, for a literal that
 * may be a template with values in it.
 */
import {
    expressionOf,
    type PatchDialect,
    type ResolvedInterpolation,
    type SourceSpan,
} from '@shoreline/lang';

/** A `${...}` of a template and the part of the template's text it gives. */
export interface InterpolationRegion {
    /** From the `${` to the `}`, counted from after the opening backtick. */
    source: SourceSpan;
    evaluatedStart: number;
    evaluatedLength: number;
}

/** Each `${...}` of a literal, counted from after its opening quote. */
function interpolationsOf(
    literal: string,
    dialect?: PatchDialect,
): SourceSpan[] {
    const node = expressionOf(literal, dialect);
    if (node?.type !== 'TemplateLiteral') {
        return [];
    }
    return node.quasis.slice(1).map((after, i) => ({
        end: after.start - 1,
        start: node.quasis[i].end - 1,
    }));
}

/**
 * The regions of a template, found by the text between them. Text that a value
 * happens to hold too can be taken for the template's own, so this is for a
 * template whose values only a run can tell.
 */
export function regionsByText(
    literal: string,
    evaluated: string,
    dialect?: PatchDialect,
): InterpolationRegion[] | null {
    const content = literal.slice(1, -1);
    const spans = interpolationsOf(literal, dialect);
    const textAfter = (i: number) =>
        content.slice(spans[i]?.end ?? 0, spans[i + 1]?.start);
    if (spans.length === 0 || !evaluated.startsWith(textAfter(-1))) {
        return null;
    }
    const regions: InterpolationRegion[] = [];
    let evaluatedStart = textAfter(-1).length;
    for (const [i, source] of spans.entries()) {
        const text = textAfter(i);
        const next =
            i === spans.length - 1
                ? evaluated.lastIndexOf(text)
                : evaluated.indexOf(text, evaluatedStart);
        if (next < evaluatedStart) {
            return null;
        }
        const evaluatedLength = next - evaluatedStart;
        regions.push({ evaluatedLength, evaluatedStart, source });
        evaluatedStart = next + text.length;
    }
    return regions;
}

/** The regions of a template whose every value has a known place. */
function regionsByResolution(
    literal: string,
    resolutions: readonly ResolvedInterpolation[],
    dialect?: PatchDialect,
): InterpolationRegion[] | null {
    const spans = interpolationsOf(literal, dialect);
    return spans.length > 0 && spans.length === resolutions.length
        ? spans.map((source, i) => ({
              evaluatedLength: resolutions[i].evaluatedLength,
              evaluatedStart: resolutions[i].evaluatedStart,
              source,
          }))
        : null;
}

/**
 * The offset in a template, counted from after its opening backtick, of an
 * offset in the text it gives; null for one inside a value's text.
 */
export function toSourceOffset(
    regions: readonly InterpolationRegion[],
    evaluated: number,
): number | null {
    let shift = 0;
    for (const { evaluatedLength, evaluatedStart, source } of regions) {
        if (evaluated < evaluatedStart) {
            break;
        }
        const evaluatedEnd = evaluatedStart + evaluatedLength;
        if (evaluated < evaluatedEnd) {
            return null;
        }
        shift = source.end - evaluatedEnd;
    }
    return evaluated + shift;
}

/**
 * The place in the patch of an offset inside a named value's text: in the
 * literal the name holds, or in one that literal names in turn. An offset
 * between two values' texts belongs to the one that begins there when it is
 * the start of a span, and to the one that ends there when it is the end.
 */
function placeInValue(
    evaluated: number,
    resolutions: readonly ResolvedInterpolation[],
    textIn: (span: SourceSpan) => string,
    edge: 'start' | 'end',
    dialect?: PatchDialect,
): number | null {
    const found = resolutions.find(({ evaluatedLength, evaluatedStart }) => {
        const offset = evaluated - evaluatedStart;
        return edge === 'start'
            ? offset >= 0 && offset < evaluatedLength
            : offset > 0 && offset <= evaluatedLength;
    });
    if (!found) {
        return null;
    }
    const { constLiteralSpan, nestedResolutions = [] } = found;
    const offset = evaluated - found.evaluatedStart;
    const nested = placeInValue(
        offset,
        nestedResolutions,
        textIn,
        edge,
        dialect,
    );
    if (nested !== null) {
        return nested;
    }
    const regions = regionsByResolution(
        textIn(constLiteralSpan),
        nestedResolutions,
        dialect,
    );
    const inLiteral = regions && toSourceOffset(regions, offset);
    return constLiteralSpan.start + 1 + (inLiteral ?? offset);
}

/**
 * Finds the place in the patch of each span of the text `evaluated` that the
 * literal at `literalSpan` gives; null for one with no place.
 */
export function spanLocator(
    literalSpan: SourceSpan,
    evaluated: string,
    resolutions: readonly ResolvedInterpolation[],
    textIn: (span: SourceSpan) => string,
    dialect?: PatchDialect,
): (start: number, end: number) => SourceSpan | null {
    const literal = textIn(literalSpan);
    const contentStart = literalSpan.start + 1;
    if (interpolationsOf(literal, dialect).length === 0) {
        return (start, end) => ({
            end: contentStart + end,
            start: contentStart + start,
        });
    }
    const regions =
        regionsByResolution(literal, resolutions, dialect) ??
        regionsByText(literal, evaluated, dialect);
    return (start, end) => {
        if (!regions) {
            return null;
        }
        const from = toSourceOffset(regions, start);
        const to = toSourceOffset(regions, end);
        if (from !== null && to !== null) {
            return { end: contentStart + to, start: contentStart + from };
        }
        const valueStart = placeInValue(
            start,
            resolutions,
            textIn,
            'start',
            dialect,
        );
        const valueEnd = placeInValue(end, resolutions, textIn, 'end', dialect);
        return valueStart === null || valueEnd === null
            ? null
            : { end: valueEnd, start: valueStart };
    };
}
