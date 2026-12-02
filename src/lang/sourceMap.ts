import {
    originalPositionFor,
    TraceMap,
    GREATEST_LOWER_BOUND,
    LEAST_UPPER_BOUND,
} from '@jridgewell/trace-mapping';
import { SpanMap, type SpanMapSegment } from 'typescript-7/ast';
import { LineIndex } from './ast';
import type { TrackCallSpan } from './lower';

export interface PatchLocation {
    /** 1-based line number in Stage 0 `.sl` patch. */
    line: number;
    /** 1-based column number (UTF-16 code units) in Stage 0 `.sl` patch. */
    column: number;
    /** 0-based UTF-16 offset in Stage 0 `.sl` patch. */
    offset: number;
}

export interface RuntimeMapperInput {
    originalSource: string;
    loweredCode: string;
    segments: readonly SpanMapSegment[];
    trackCallSpans: readonly TrackCallSpan[];
    sourceMapText?: string;
}

/**
 * Two-hop position mapper from Stage 3 runnable JS (V8 stack frames) through
 * `transpileModule`'s V3 SourceMap and Stage 2b `SpanMap` back to Stage 0 `.sl`.
 */
export class RuntimePositionMapper {
    readonly originalLines: LineIndex;
    readonly loweredLines: LineIndex;
    readonly spanMap: SpanMap;
    private readonly traceMap: TraceMap | null;

    constructor(private readonly input: RuntimeMapperInput) {
        this.originalLines = new LineIndex(input.originalSource);
        this.loweredLines = new LineIndex(input.loweredCode);
        this.spanMap = new SpanMap(input.segments);
        this.traceMap = input.sourceMapText
            ? new TraceMap(input.sourceMapText)
            : null;
    }

    /** Maps a Stage 2b lowered TS UTF-16 offset back to Stage 0 `.sl`. */
    loweredOffsetToPatch(tsOffset: number): PatchLocation | null {
        const mapped = this.spanMap.virtualToOriginalPosition(tsOffset);
        if (!SpanMap.isNone(mapped.fidelity)) {
            const pos = this.originalLines.positionAt(mapped.position);
            return {
                column: pos.character + 1,
                line: pos.line + 1,
                offset: mapped.position,
            };
        }
        // Fallback: error inside synthesized `__sl_track(...)` glue maps to its track label.
        for (const span of this.input.trackCallSpans) {
            if (tsOffset >= span.virtualStart && tsOffset <= span.virtualEnd) {
                const pos = this.originalLines.positionAt(span.labelStart);
                return {
                    column: pos.character + 1,
                    line: pos.line + 1,
                    offset: span.labelStart,
                };
            }
        }
        return null;
    }

    /**
     * Maps a 1-based `(jsLine, jsColumn)` from a V8 stack frame in Stage 3 JS
     * back to a 1-based `(line, column)` + offset in the Stage 0 `.sl` patch.
     */
    mapRuntimePositionToPatch(
        jsLine: number,
        jsColumn: number,
    ): PatchLocation | null {
        let tsOffset: number;
        if (this.traceMap) {
            const col0 = Math.max(0, jsColumn - 1);
            let mapped = originalPositionFor(this.traceMap, {
                bias: GREATEST_LOWER_BOUND,
                column: col0,
                line: jsLine,
            });
            if (mapped.line === null || mapped.column === null) {
                mapped = originalPositionFor(this.traceMap, {
                    bias: LEAST_UPPER_BOUND,
                    column: col0,
                    line: jsLine,
                });
            }
            if (mapped.line === null || mapped.column === null) {
                return null;
            }
            tsOffset = this.loweredLines.offsetAt(
                mapped.line - 1,
                mapped.column,
            );
        } else {
            tsOffset = this.loweredLines.offsetAt(
                jsLine - 1,
                Math.max(0, jsColumn - 1),
            );
        }
        return this.loweredOffsetToPatch(tsOffset);
    }

    /** Rewrites `at line N[, column M]` and `(line N)` references in an error message. */
    mapErrorMessage(message: string): string {
        return message
            .replace(
                /\bat line (\d+)(?:, column (\d+))?/g,
                (match, lineStr: string, colStr?: string) => {
                    const line = Number(lineStr);
                    const col = colStr ? Number(colStr) : 1;
                    const mapped = this.mapRuntimePositionToPatch(line, col);
                    if (!mapped) {
                        return match;
                    }
                    return colStr
                        ? `at line ${mapped.line}, column ${mapped.column}`
                        : `at line ${mapped.line}`;
                },
            )
            .replace(/\(line (\d+)\)/g, (match, lineStr: string) => {
                const mapped = this.mapRuntimePositionToPatch(
                    Number(lineStr),
                    1,
                );
                return mapped ? `(line ${mapped.line})` : match;
            });
    }
}
