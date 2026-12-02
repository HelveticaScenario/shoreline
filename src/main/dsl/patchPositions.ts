import { generatedPositionFor, TraceMap } from '@jridgewell/trace-mapping';
import { SpanMap, SpanMapFeature, type SpanMapSegment } from 'typescript-7/ast';
import {
    LineIndex,
    RuntimePositionMapper,
    type TrackCallSpan,
} from '@shoreline/lang';
import {
    FIRST_LINE_COLUMN_OFFSET,
    type ResolvedInterpolation,
    type SourceSpan,
} from '../../shared/dsl/spanTypes';
import type { VuMeterDef } from '../../shared/dsl/vuMeterTypes';
import type { DSLExecutionResult } from './executor';
import { ARGUMENT_SPANS_KEY } from './factories';
import type { ScopeWithLocation } from './GraphBuilder';
import type { CallSiteKey } from './sourceAnalysisTypes';

export interface PatchPositionsInput {
    originalSource: string;
    loweredCode: string;
    jsCode: string;
    segments: readonly SpanMapSegment[];
    trackCallSpans: readonly TrackCallSpan[];
    sourceMapText?: string;
}

/**
 * Positions in the runnable Stage 3 JS a patch executes as, read back as the
 * Stage 0 `.sl` patch's own via V3 SourceMap + Stage 2b `SpanMap`.
 * Line/column pairs are 1-based and carry `FIRST_LINE_COLUMN_OFFSET` on line 1.
 */
export class PatchPositions {
    private readonly mapper: RuntimePositionMapper;
    private readonly jsLines: LineIndex;
    private readonly traceMap: TraceMap | null;
    private readonly segments: readonly SpanMapSegment[];
    private readonly originalSource: string;

    constructor(private readonly input: PatchPositionsInput) {
        this.originalSource = input.originalSource;
        this.segments = input.segments;
        this.jsLines = new LineIndex(input.jsCode);
        this.mapper = new RuntimePositionMapper({
            loweredCode: input.loweredCode,
            originalSource: input.originalSource,
            segments: input.segments,
            sourceMapText: input.sourceMapText,
            trackCallSpans: input.trackCallSpans,
        });
        this.traceMap = input.sourceMapText
            ? new TraceMap(input.sourceMapText)
            : null;
    }

    /** Whether the patch runs verbatim with no source map or rewrite. */
    get identity(): boolean {
        return (
            !this.traceMap &&
            this.input.jsCode === this.input.originalSource &&
            this.input.loweredCode === this.input.originalSource
        );
    }

    /** Maps a Stage 3 JS UTF-16 offset back to a Stage 0 `.sl` offset. */
    offset(jsOffset: number): number {
        const clamped = Math.max(
            0,
            Math.min(jsOffset, this.input.jsCode.length),
        );
        if (this.traceMap) {
            const pos = this.jsLines.positionAt(clamped);
            const mapped = this.mapper.mapRuntimePositionToPatch(
                pos.line + 1,
                pos.character + 1,
            );
            return mapped ? mapped.offset : this.originalSource.length;
        }
        const mapped = this.mapper.loweredOffsetToPatch(clamped);
        if (mapped) {
            return mapped.offset;
        }
        // Synthetic text before a copied segment resolves to that segment's start.
        for (const seg of this.segments) {
            if (
                seg.features !== SpanMapFeature.None &&
                seg.virtualStart >= clamped
            ) {
                return seg.originalStart;
            }
        }
        return this.originalSource.length;
    }

    /** Maps a Stage 3 JS `[start, end)` span back to Stage 0 `.sl`. */
    span(start: number, end: number): { start: number; end: number } {
        if (!this.traceMap) {
            const s = this.mapper.spanMap.virtualToOriginalPosition(start);
            const e =
                end > start
                    ? this.mapper.spanMap.virtualToOriginalPosition(end - 1)
                    : s;
            if (!SpanMap.isNone(s.fidelity) && !SpanMap.isNone(e.fidelity)) {
                const origEnd = end > start ? e.position + 1 : s.position;
                return {
                    end: Math.max(s.position, origEnd),
                    start: s.position,
                };
            }
            const from = this.offset(start);
            let maxEnd = from;
            for (const seg of this.segments) {
                if (
                    seg.features !== SpanMapFeature.None &&
                    seg.virtualEnd > start &&
                    seg.virtualStart < end
                ) {
                    const segEnd = Math.min(seg.virtualEnd, end);
                    const delta = segEnd - seg.virtualStart;
                    maxEnd = Math.max(maxEnd, seg.originalStart + delta);
                }
            }
            return { end: maxEnd, start: from };
        }
        const from = this.offset(start);
        const to = end > start ? this.offset(end - 1) + 1 : from;
        return { end: Math.max(from, to), start: from };
    }

    /** Maps a 1-based runtime `(line, column)` (with line-1 offset) back to `.sl`. */
    location(line: number, column: number): { line: number; column: number } {
        const colNoShift = column - (line === 1 ? FIRST_LINE_COLUMN_OFFSET : 0);
        const mapped = this.mapper.mapRuntimePositionToPatch(
            Math.max(1, line),
            Math.max(1, colNoShift),
        );
        if (mapped) {
            return {
                column:
                    mapped.column +
                    (mapped.line === 1 ? FIRST_LINE_COLUMN_OFFSET : 0),
                line: mapped.line,
            };
        }
        const jsOffset = this.jsLines.offsetAt(
            Math.max(0, line - 1),
            Math.max(0, colNoShift - 1),
        );
        const origOffset = this.offset(jsOffset);
        const pos = this.mapper.originalLines.positionAt(origOffset);
        const patchLine = pos.line + 1;
        return {
            column:
                pos.character +
                1 +
                (patchLine === 1 ? FIRST_LINE_COLUMN_OFFSET : 0),
            line: patchLine,
        };
    }

    /** Maps a Stage 2b lowered TS offset forward to a 1-based runtime `(line, column)`. */
    runtimeLocationForLoweredOffset(tsOffset: number): {
        line: number;
        column: number;
    } {
        const pos = this.mapper.loweredLines.positionAt(tsOffset);
        if (this.traceMap && this.traceMap.sources[0]) {
            const gen = generatedPositionFor(this.traceMap, {
                column: pos.character,
                line: pos.line + 1,
                source: this.traceMap.sources[0],
            });
            if (gen.line !== null && gen.column !== null) {
                return {
                    column:
                        gen.column +
                        1 +
                        (gen.line === 1 ? FIRST_LINE_COLUMN_OFFSET : 0),
                    line: gen.line,
                };
            }
        }
        const line = pos.line + 1;
        return {
            column:
                pos.character + 1 + (line === 1 ? FIRST_LINE_COLUMN_OFFSET : 0),
            line,
        };
    }

    /** Maps a runtime line number back to the `.sl` line number. */
    line(line: number): number {
        return this.location(
            line,
            line === 1 ? FIRST_LINE_COLUMN_OFFSET + 1 : 1,
        ).line;
    }
}

type Location = { line: number; column: number };

/**
 * Rewrites every runtime position in `result` back into Stage 0 `.sl`
 * coordinates via `positions`.
 */
export function readAsPatch(
    result: DSLExecutionResult,
    positions: PatchPositions,
): DSLExecutionResult {
    if (positions.identity) {
        return result;
    }
    const moved = new WeakSet<Location>();
    const move = (location: Location | undefined) => {
        if (location && !moved.has(location)) {
            Object.assign(
                location,
                positions.location(location.line, location.column),
            );
            moved.add(location);
        }
    };
    const key = (k: string): CallSiteKey => {
        const [line, column] = k.split(':').map(Number);
        const at = positions.location(line, column);
        return `${at.line}:${at.column}`;
    };
    const span = (s: SourceSpan) => {
        const at = positions.span(s.start, s.end);
        return s.start === 0 && s.end === 0 ? s : at;
    };
    const interpolations = (list: readonly ResolvedInterpolation[]) =>
        list.map((r): ResolvedInterpolation => ({
            ...r,
            constLiteralSpan: span(r.constLiteralSpan),
            ...(r.nestedResolutions && {
                nestedResolutions: interpolations(r.nestedResolutions),
            }),
        }));

    for (const location of result.sourceLocationMap.values()) {
        move(location);
    }
    for (const control of [...result.sliders, ...result.buttons]) {
        move(control.sourceLocation);
    }
    for (const panel of [...result.eqPanels, ...result.keyframesPanels]) {
        move(panel.sourceLocation);
        move(panel.zoneLocation);
    }
    for (const roll of result.pianorolls) {
        move(roll.sourceLocation);
    }
    for (const preview of result.videoPreviews) {
        move(preview.sourceLocation);
    }
    for (const record of [
        ...result.outputResolutions,
        ...result.moduleChannels,
    ]) {
        move(record);
    }
    for (const scope of result.patch.scopes as ScopeWithLocation[]) {
        move(scope.sourceLocation);
    }
    for (const meter of (result.patch.vuMeters ?? []) as VuMeterDef[]) {
        move(meter.sourceLocation);
    }
    const remapValueSpans = (value: unknown): void => {
        if (!value || typeof value !== 'object') {
            return;
        }
        if (Array.isArray(value)) {
            for (const item of value) {
                remapValueSpans(item);
            }
            return;
        }
        const obj = value as Record<string, unknown>;
        if (
            obj.argument_span &&
            typeof obj.argument_span === 'object' &&
            'start' in obj.argument_span &&
            'end' in obj.argument_span
        ) {
            obj.argument_span = span(obj.argument_span as SourceSpan);
        }
        if (Array.isArray(obj.argument_spans)) {
            obj.argument_spans = obj.argument_spans.map((s) =>
                s && typeof s === 'object' && 'start' in s && 'end' in s
                    ? span(s as SourceSpan)
                    : s,
            );
        }
        for (const [k, v] of Object.entries(obj)) {
            if (
                k !== ARGUMENT_SPANS_KEY &&
                k !== 'argument_span' &&
                k !== 'argument_spans'
            ) {
                remapValueSpans(v);
            }
        }
    };

    for (const module of result.patch.modules) {
        const params = module.params as Record<string, unknown>;
        const spans = params[ARGUMENT_SPANS_KEY] as
            Record<string, SourceSpan> | undefined;
        if (spans) {
            params[ARGUMENT_SPANS_KEY] = Object.fromEntries(
                Object.entries(spans).map(([name, s]) => [name, span(s)]),
            );
        }
        remapValueSpans(params);
    }
    const lineOf = (line: number) => positions.line(line);
    return {
        ...result,
        callSiteSpans: new Map(
            [...result.callSiteSpans].map(([k, call]) => [
                key(k),
                {
                    endLine: lineOf(call.endLine),
                    startLine: lineOf(call.startLine),
                },
            ]),
        ),
        interpolationResolutions: new Map(
            [...result.interpolationResolutions].map(([k, list]) => {
                const [start, end] = k.split(':').map(Number);
                const at = span({ end, start });
                return [`${at.start}:${at.end}`, interpolations(list)];
            }),
        ),
    };
}

/** `message` with each patch line or column it names read as the patch's. */
export function messageAsPatch(
    message: string,
    positions: PatchPositions,
): string {
    if (positions.identity) {
        return message;
    }
    return message.replace(
        /\bat line (\d+)(, column (\d+))?|\(line (\d+)\)/g,
        (_text, atLine, withColumn, column, inParens) => {
            if (inParens !== undefined) {
                return `(line ${positions.line(Number(inParens))})`;
            }
            if (withColumn === undefined) {
                return `at line ${positions.line(Number(atLine))}`;
            }
            const line = Number(atLine);
            const shift = (l: number) =>
                l === 1 ? FIRST_LINE_COLUMN_OFFSET : 0;
            const at = positions.location(line, Number(column) + shift(line));
            return `at line ${at.line}, column ${at.column - shift(at.line)}`;
        },
    );
}
