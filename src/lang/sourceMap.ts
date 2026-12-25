import {
    originalPositionFor,
    TraceMap,
    GREATEST_LOWER_BOUND,
    LEAST_UPPER_BOUND,
} from '@jridgewell/trace-mapping';
import {
    SpanMap,
    SpanMapKind,
    type SpanMapFeature,
    type SpanMapSegment,
} from 'typescript-7/ast';
import type { CompiledPatch } from './compiledPatch';
import { LineIndex, V8LineIndex } from './lineIndex';
import type { TrackCallSpan } from './lower';
import type { RunTableCall } from './runTable';
import type { SourceSpan } from './spans';

/**
 * Where the patch has `span` of its lowered code, as `feature` sees it, and
 * whether as it is there.
 */
export function toPatchSpan(
    spanMap: SpanMap,
    { end, start }: SourceSpan,
    feature?: SpanMapFeature,
): { span: SourceSpan; exact: boolean } | null {
    const lowered = { end, pos: start };
    const { fidelity, range } =
        feature === undefined
            ? spanMap.virtualToOriginalSpan(lowered)
            : spanMap.virtualToOriginalSpanForFeature(lowered, feature);
    if (SpanMap.isNone(fidelity)) {
        return null;
    }
    const isFullAtom =
        !SpanMap.isExact(fidelity) &&
        spanMap.segments.some(
            (seg) =>
                seg.kind === SpanMapKind.Atom &&
                seg.virtualStart === start &&
                seg.virtualEnd === end &&
                (feature === undefined ||
                    ((seg.features as number) & (feature as number)) ===
                        (feature as number)),
        );
    return {
        exact: SpanMap.isExact(fidelity) || isFullAtom,
        span: { end: range.end, start: range.pos },
    };
}

/** The call written for a track that `offset` of the lowered code is in. */
export function trackCallAt(
    calls: readonly TrackCallSpan[],
    offset: number,
): TrackCallSpan | undefined {
    return calls.find(
        ({ virtualEnd, virtualStart }) =>
            virtualStart <= offset && offset <= virtualEnd,
    );
}

/**
 * Where the patch has `offset` of its lowered code: at the track's label for
 * code written for a track, or null for other code it does not have.
 */
export function loweredToPatch(
    spanMap: SpanMap,
    trackCallSpans: readonly TrackCallSpan[],
    offset: number,
): number | null {
    const mapped = spanMap.virtualToOriginalPosition(offset);
    if (!SpanMap.isNone(mapped.fidelity)) {
        return mapped.position;
    }
    return trackCallAt(trackCallSpans, offset)?.labelStart ?? null;
}

/** What maps a lowering's code back to its patch. */
export interface LoweredPositions {
    readonly spanMap: SpanMap;
    readonly segments: readonly SpanMapSegment[];
    readonly trackCallSpans: readonly TrackCallSpan[];
}

/**
 * Where a patch of `patchLength` characters has `span` of its lowered code,
 * for a diagnostic: generated text outside a track stands for the patch text
 * it comes before.
 */
export function loweredSpanToPatch(
    { segments, spanMap, trackCallSpans }: LoweredPositions,
    { end, start }: SourceSpan,
    patchLength: number,
): SourceSpan {
    const offset = (at: number) =>
        loweredToPatch(spanMap, trackCallSpans, at) ??
        segments.find((s) => s.virtualStart >= at)?.originalStart ??
        patchLength;
    const from = offset(start);
    const last = offset(Math.max(start, end - 1));
    return { end: Math.max(from, last + 1), start: from };
}

/** A place in a patch, with its 1-based line and column in the editor. */
export interface PatchLocation {
    offset: number;
    line: number;
    column: number;
}

/**
 * Reads places in a compiled patch's JavaScript as places in its text, and
 * finds the calls there.
 */
export class PatchPositions {
    private readonly lines: LineIndex;
    private readonly loweredLines: V8LineIndex;
    private readonly spanMap: SpanMap;
    private readonly traceMap: TraceMap;
    private readonly calls: ReadonlyMap<number, RunTableCall>;

    constructor(private readonly compiled: CompiledPatch) {
        this.lines = new LineIndex(compiled.source);
        this.loweredLines = new V8LineIndex(compiled.loweredCode);
        this.spanMap = new SpanMap(compiled.segments);
        this.traceMap = new TraceMap(compiled.sourceMapText);
        this.calls = new Map(
            compiled.runTable.calls.map((call) => [call.anchor, call]),
        );
    }

    /** The call the patch has at a place. */
    callAt({ offset }: PatchLocation): RunTableCall | undefined {
        return this.calls.get(offset);
    }

    /** The place of an offset into the patch. */
    at(offset: number): PatchLocation {
        const { character, line } = this.lines.positionAt(offset);
        return { column: character + 1, line: line + 1, offset };
    }

    /**
     * Where the patch has what runs at a 1-based line and column of its
     * JavaScript, if that is in the patch.
     */
    ofRuntime(line: number, column: number): PatchLocation | undefined {
        if (line < 1) {
            return undefined;
        }
        const needle = { column: Math.max(0, column - 1), line };
        for (const bias of [GREATEST_LOWER_BOUND, LEAST_UPPER_BOUND] as const) {
            const mapped = originalPositionFor(this.traceMap, {
                ...needle,
                bias,
            });
            if (mapped.line !== null) {
                const offset = loweredToPatch(
                    this.spanMap,
                    this.compiled.trackCallSpans,
                    this.loweredLines.offsetAt(mapped.line - 1, mapped.column),
                );
                return offset === null ? undefined : this.at(offset);
            }
        }
        return undefined;
    }
}
