import { SpanMapFeature, SpanMapKind } from 'typescript-7/ast';
import { expect } from 'vitest';
import {
    buildPatchDocumentTree,
    isIdentifier,
    lowerShoreline,
    lowerSlotsForRuntime,
    parseShoreline,
    projectOriginalPosition,
    validateShorelineAst,
    walkAst,
    type LoweredResult,
    type ParseResult,
} from '../index';

/** For the checker, or to run as the app runs it. */
export type LowerMode = 'check' | 'runtime';

/** A patch as TypeScript, mapped back to the patch. */
export type Lowered = Pick<
    LoweredResult,
    'code' | 'segments' | 'spanMap' | 'trackCallSpans' | 'validation'
>;

export function lowerParsed(parsed: ParseResult, mode: LowerMode): Lowered {
    if (mode === 'check') {
        return lowerShoreline(parsed);
    }
    return {
        ...lowerSlotsForRuntime(buildPatchDocumentTree(parsed)),
        validation: validateShorelineAst(parsed),
    };
}

export function lower(source: string, mode: LowerMode): Lowered {
    return lowerParsed(parseShoreline(source, { cache: false }), mode);
}

/** What breaks a segment's place in the lowered text or the text it copies. */
function segmentError(
    { code, segments }: Lowered,
    source: string,
    index: number,
): string | null {
    const seg = segments[index];
    const copied = code.slice(seg.virtualStart, seg.virtualEnd);
    if (seg.virtualStart < (segments[index - 1]?.virtualEnd ?? 0)) {
        return `overlaps the one before it: ${copied}`;
    }
    if (seg.virtualEnd <= seg.virtualStart || seg.virtualEnd > code.length) {
        return `covers no text: ${seg.virtualStart}-${seg.virtualEnd}`;
    }
    if (
        seg.originalStart < 0 ||
        seg.originalEnd < seg.originalStart ||
        seg.originalEnd > source.length
    ) {
        return `is outside the patch: ${copied}`;
    }
    const original = source.slice(seg.originalStart, seg.originalEnd);
    return seg.kind === SpanMapKind.Verbatim && copied !== original
        ? `says ${copied} for ${original}`
        : null;
}

/** Checks that segments are in order, in bounds and copy what they map. */
export function expectSoundSegments(lowered: Lowered, source: string): void {
    for (let i = 0; i < lowered.segments.length; i++) {
        const error = segmentError(lowered, source, i);
        if (error) {
            expect.unreachable(`segment ${i} ${error}\n\n${lowered.code}`);
        }
    }
}

export const WORKED_EXAMPLE = [
    'const KEY = (octave?: number) => `a${octave}(dorian)`',
    '$setTempo(130)',
    '',
    'kick: $tr909.kick($`0 0 0 <0!3 [0 0]>`)',
    'bass$sc: $saw(seq := $`<0 4 9 2>`.scale(KEY(1))).amp($perc(seq))',
    'sc: $group((mix) => mix.comp({ sidechain: kick })).track({ gain: 4.7 })',
    'verb: $bus((mix) => mix.plate())',
    'lead: $sine(seq).track({ sends: [verb, 2] })',
].join('\n');

/** The lowered text of both modes, each after a line that names it. */
export function bothModes(source: string): string {
    const modes = (['check', 'runtime'] as const).map((mode) => {
        const lowered = lower(source, mode);
        expectSoundSegments(lowered, source);
        return `--- ${mode}\n${lowered.code}`;
    });
    return `\n${modes.join('\n')}\n`;
}

/**
 * Checks that each name in the patch leads to the same name in the lowered
 * text, at its start, middle and end, and from there back to its place.
 */
export function expectNamesRoundTrip(
    parsed: ParseResult,
    lowered: Lowered,
): number {
    let count = 0;
    walkAst(parsed.program, (node) => {
        // A pattern quote's text is not names to the checker.
        if (node.type === 'InvalidPatternQuote') {
            return false;
        }
        if (!isIdentifier(node)) {
            return true;
        }
        const { name, start } = node;
        // A node includes the type written after its name.
        const end = start + name.length;
        const at = projectOriginalPosition(
            lowered.spanMap,
            start,
            SpanMapFeature.References,
        );
        const report = `${name} at ${start}\n${parsed.source}\n\n${lowered.code}`;
        if (at === null || !lowered.code.startsWith(name, at)) {
            expect.unreachable(`no place for ${report}`);
        }
        for (const offset of [start, (start + end) >> 1, end]) {
            const there = projectOriginalPosition(
                lowered.spanMap,
                offset,
                SpanMapFeature.References,
            );
            if (there !== at + (offset - start)) {
                expect.unreachable(`${offset} leads to ${there} for ${report}`);
            }
        }
        const back = lowered.spanMap.virtualToOriginalSpan({
            end: at + name.length,
            pos: at,
        }).range;
        if (back.pos !== start || back.end !== end) {
            expect.unreachable(`${back.pos}-${back.end} back from ${report}`);
        }
        count++;
        return true;
    });
    return count;
}

const EXPRESSION = /(?:Expression|Literal|Quote)$/;

/**
 * Checks that each expression in the patch leads to lowered text that leads
 * back to the whole of the expression.
 */
export function expectExpressionsRoundTrip(
    parsed: ParseResult,
    lowered: Lowered,
): number {
    const { code, spanMap } = lowered;
    let count = 0;
    walkAst(parsed.program, (node) => {
        if (!EXPRESSION.test(node.type) || node.type.startsWith('TS')) {
            return;
        }
        const { end, start } = node;
        const ranges = spanMap.originalToVirtualSpans(
            { end, pos: start },
            SpanMapFeature.Hover,
        );
        const found = ranges.some(({ range }) => {
            const back = spanMap.virtualToOriginalSpan(range).range;
            return back.pos === start && back.end === end;
        });
        if (!found) {
            const text = parsed.source.slice(start, end);
            expect.unreachable(`no way back to ${text}\n\n${code}`);
        }
        count++;
    });
    return count;
}
