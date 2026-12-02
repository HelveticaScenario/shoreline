import {
    SpanMap,
    SpanMapFeature,
    SpanMapKind,
    type SpanMapSegment,
} from 'typescript-7/ast';

export const SL_TRACK_FN = '__sl_track';
export const SL_TAP_TYPE = '__SlTap';

/**
 * Internal ambient declarations loaded by `shoreline-lsp`'s project alongside
 * `shoreline.d.ts`, kept out of user-facing docs and completions.
 */
export const SHORELINE_PRELUDE_DTS = `export {};
declare global {
    interface __SlTrackOptions {
        muted: boolean;
        soloed: boolean;
        channel?: number;
        mono?: boolean;
        group?: unknown;
    }
    /** @internal */
    function ${SL_TRACK_FN}<T>(
        index: number,
        name: string,
        opts: __SlTrackOptions,
        value: T,
    ): T;
    /** @internal */
    type ${SL_TAP_TYPE}<T> = 0 extends 1 & T
        ? TrackTap
        : [T] extends [BusRooted | Track<BusRooted>]
          ? BusTap
          : [T] extends [GroupRooted | Track<GroupRooted>]
            ? GroupTap
            : TrackTap;
}
`;

export class SpanEmitter {
    code = '';
    readonly segments: SpanMapSegment[] = [];

    constructor(private readonly source: string) {}

    writeSynthetic(text: string): void {
        if (text.length > 0) {
            this.code += text;
        }
    }

    writeVerbatim(
        originalStart: number,
        originalEnd: number,
        features: SpanMapFeature = SpanMapFeature.All,
    ): void {
        if (originalEnd <= originalStart) {
            return;
        }
        const virtualStart = this.code.length;
        const slice = this.source.slice(originalStart, originalEnd);
        this.code += slice;
        const virtualEnd = this.code.length;
        const last = this.segments.at(-1);
        if (
            last &&
            last.kind === SpanMapKind.Verbatim &&
            last.features === features &&
            last.virtualEnd === virtualStart &&
            last.originalEnd === originalStart
        ) {
            this.segments[this.segments.length - 1] = {
                ...last,
                originalEnd,
                virtualEnd,
            };
        } else {
            this.segments.push({
                features,
                kind: SpanMapKind.Verbatim,
                originalEnd,
                originalStart,
                virtualEnd,
                virtualStart,
            });
        }
    }

    writeAtom(
        text: string,
        originalStart: number,
        originalEnd: number,
        features: SpanMapFeature,
    ): void {
        if (text.length === 0) {
            return;
        }
        const virtualStart = this.code.length;
        this.code += text;
        const virtualEnd = this.code.length;
        this.segments.push({
            features,
            kind: SpanMapKind.Atom,
            originalEnd,
            originalStart,
            virtualEnd,
            virtualStart,
        });
    }
}

/**
 * Maps an original UTF-16 offset to the best virtual offset for `feature`.
 * Prefers a segment strictly containing `originalOffset` over a preceding
 * segment that merely ends at `originalOffset`.
 */
export function projectOriginalPosition(
    spanMap: SpanMap,
    originalOffset: number,
    feature: SpanMapFeature,
): number | null {
    const interior = spanMap.segments.find(
        (seg) =>
            ((seg.features as number) & (feature as number)) ===
                (feature as number) &&
            seg.originalStart <= originalOffset &&
            originalOffset < seg.originalEnd,
    );
    if (interior) {
        return interior.kind === SpanMapKind.Verbatim
            ? interior.virtualStart + (originalOffset - interior.originalStart)
            : interior.virtualStart;
    }
    const candidates = spanMap.originalToVirtualPositions(
        originalOffset,
        feature,
    );
    return candidates.length > 0 ? candidates[0].position : null;
}
