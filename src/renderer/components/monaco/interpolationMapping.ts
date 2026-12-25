/**
 * Where the text a pattern literal gives sits in the patch, for a literal that
 * may be a template with values in it.
 */
import {
    expressionOf,
    type ResolvedInterpolation,
    type SourceSpan,
} from '@shoreline/lang';

/**
 * A `${...}` of a template, or several with no text between them, and the part
 * of the template's text it gives.
 */
interface InterpolationRegion {
    /** From the `${` to the `}`, counted from after the opening backtick. */
    source: SourceSpan;
    evaluatedStart: number;
    evaluatedLength: number;
}

/** Each `${...}` of a literal, counted from after its opening quote. */
function interpolationsOf(literal: string): SourceSpan[] {
    const node = expressionOf(literal);
    if (node?.type !== 'TemplateLiteral') {
        return [];
    }
    return node.quasis.slice(1).map((after, i) => ({
        end: after.start - 1,
        start: node.quasis[i].end - 1,
    }));
}

/**
 * The regions of a template, found by the text between them, for one whose
 * values only a run can tell. A value may hold that text too, so these are
 * the regions with that text as early as it can be, and as late. A place the
 * two agree on is sure.
 */
function regionsByText(
    literal: string,
    evaluated: string,
): InterpolationRegion[][] {
    const content = literal.slice(1, -1);
    const spans: SourceSpan[] = [];
    for (const span of interpolationsOf(literal)) {
        const last = spans.at(-1);
        // Nothing tells where one value ends and the next begins.
        if (last?.end === span.start) {
            last.end = span.end;
        } else {
            spans.push(span);
        }
    }
    const first = spans[0].start;
    const last = evaluated.length - (content.length - spans.at(-1)!.end);
    const between = spans
        .slice(1)
        .map(({ start }, i) => content.slice(spans[i].end, start));
    const early: number[] = [];
    let at = first;
    for (const text of between) {
        const found = evaluated.indexOf(text, at);
        early.push(found);
        at = found + text.length;
    }
    const late: number[] = [];
    at = last;
    for (const text of between.toReversed()) {
        at = evaluated.lastIndexOf(text, at - text.length);
        late.unshift(at);
    }
    return [early, late].map((starts) =>
        spans.map((source, i) => {
            const evaluatedStart =
                i === 0 ? first : starts[i - 1] + between[i - 1].length;
            return {
                evaluatedLength: (starts[i] ?? last) - evaluatedStart,
                evaluatedStart,
                source,
            };
        }),
    );
}

/** The regions of a template whose every value has a known place. */
function regionsByResolution(
    literal: string,
    resolutions: readonly ResolvedInterpolation[],
): InterpolationRegion[] | null {
    const spans = interpolationsOf(literal);
    return spans.length > 0 && spans.length === resolutions.length
        ? spans.map((source, i) => ({
              evaluatedLength: resolutions[i].evaluatedLength,
              evaluatedStart: resolutions[i].evaluatedStart,
              source,
          }))
        : null;
}

/**
 * The offset in a template, counted from after its opening backtick, of the
 * `edge` of a span at an offset in the text it gives; null for one inside a
 * value's text. A value that gives no text is outside a span at either edge.
 */
function toSourceOffset(
    regions: readonly InterpolationRegion[],
    evaluated: number,
    edge: 'start' | 'end',
): number | null {
    let shift = 0;
    for (const { evaluatedLength, evaluatedStart, source } of regions) {
        const isAtStart = evaluated === evaluatedStart;
        if (
            evaluated < evaluatedStart ||
            (isAtStart && (evaluatedLength > 0 || edge === 'end'))
        ) {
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

/** Whether a template gives `evaluated` when its values fill `regions`. */
function fits(
    literal: string,
    regions: readonly InterpolationRegion[],
    evaluated: string,
): boolean {
    const content = literal.slice(1, -1);
    let source = 0;
    let at = 0;
    for (const region of regions) {
        if (region.evaluatedLength < 0) {
            return false;
        }
        const text = content.slice(source, region.source.start);
        if (evaluated.slice(at, region.evaluatedStart) !== text) {
            return false;
        }
        source = region.source.end;
        at = region.evaluatedStart + region.evaluatedLength;
    }
    return evaluated.slice(at) === content.slice(source);
}

/** Finds where a span of the text a literal gives is written. */
type SpanLocator = (start: number, end: number) => SourceSpan | null;

/** The locator of the text a literal holds, outside any named value in it. */
function ownTextLocator(
    literalSpan: SourceSpan,
    evaluated: string,
    resolutions: readonly ResolvedInterpolation[],
    text: string,
): SpanLocator {
    // A template gives each line break as LF, whichever the file has.
    const literal = text.replace(/\r\n/g, '\n');
    const crlfs = Array.from(
        text.matchAll(/\r\n/g),
        ({ index }, i) => index - i,
    );
    const inPatch = (offset: number) =>
        literalSpan.start +
        1 +
        offset +
        crlfs.filter((at) => at < offset + 1).length;
    const placeAt = (from: number, to: number): SourceSpan => ({
        end: inPatch(to),
        start: inPatch(from),
    });
    if (interpolationsOf(literal).length === 0) {
        const content = literal.slice(1, -1);
        return content === evaluated ? placeAt : () => null;
    }
    const resolved = regionsByResolution(literal, resolutions);
    const [regions, others = regions] = resolved
        ? [resolved]
        : regionsByText(literal, evaluated);
    if (![regions, others].every((found) => fits(literal, found, evaluated))) {
        return () => null;
    }
    const sourceOffset = (offset: number, edge: 'start' | 'end') => {
        const found = toSourceOffset(regions, offset, edge);
        return found === toSourceOffset(others, offset, edge) ? found : null;
    };
    return (start, end) => {
        const from = sourceOffset(start, 'start');
        const to = sourceOffset(end, 'end');
        return from === null || to === null ? null : placeAt(from, to);
    };
}

/**
 * Finds the place in the patch of each span of the text `evaluated` that the
 * literal at `literalSpan` gives: in the literal a named value holds when that
 * gives all of it, or else in this one, where it may take in a `${...}`. Null
 * for a span with no place, as every one has when the literal cannot give
 * that text.
 */
export function spanLocator(
    literalSpan: SourceSpan,
    evaluated: string,
    resolutions: readonly ResolvedInterpolation[],
    textIn: (span: SourceSpan) => string,
): SpanLocator {
    const own = ownTextLocator(
        literalSpan,
        evaluated,
        resolutions,
        textIn(literalSpan),
    );
    const values = resolutions.map(
        ({
            constLiteralSpan,
            evaluatedLength,
            evaluatedStart,
            nestedResolutions = [],
        }) => {
            const evaluatedEnd = evaluatedStart + evaluatedLength;
            return {
                evaluatedEnd,
                evaluatedStart,
                locate: spanLocator(
                    constLiteralSpan,
                    evaluated.slice(evaluatedStart, evaluatedEnd),
                    nestedResolutions,
                    textIn,
                ),
            };
        },
    );
    return (start, end) => {
        if (start >= end) {
            return null;
        }
        const value = values.find(
            ({ evaluatedEnd, evaluatedStart }) =>
                evaluatedStart <= start && end <= evaluatedEnd,
        );
        return value
            ? value.locate(
                  start - value.evaluatedStart,
                  end - value.evaluatedStart,
              )
            : own(start, end);
    };
}
