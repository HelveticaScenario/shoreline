import {
    PatchOffsets,
    type Desugared,
    type Segment,
} from '../../shared/dsl/inlineBindings';
import {
    FIRST_LINE_COLUMN_OFFSET,
    type ResolvedInterpolation,
    type SourceSpan,
} from '../../shared/dsl/spanTypes';
import type { DSLExecutionResult } from './executor';
import { ARGUMENT_SPANS_KEY } from './factories';
import type { ScopeWithLocation } from './GraphBuilder';
import type { CallSiteKey } from './sourceAnalysisTypes';
import type { VuMeterDef } from '../../shared/dsl/vuMeterTypes';

/** Offsets at which each line of `text` starts. */
function lineStarts(text: string): number[] {
    const starts = [0];
    for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) {
        starts.push(i + 1);
    }
    return starts;
}

/**
 * Positions in the text a patch runs as, read back as the patch's own. Line
 * and column pairs are 1-based and take the runtime's form, line 1's columns
 * shifted by `FIRST_LINE_COLUMN_OFFSET`, in both texts.
 */
export class PatchPositions {
    private readonly offsets: PatchOffsets;
    private readonly runLines: number[];
    private readonly patchLines: number[];

    constructor(
        private readonly desugared: Pick<Desugared, 'segments' | 'text'>,
        private readonly source: string,
    ) {
        this.offsets = new PatchOffsets(desugared.segments);
        this.runLines = lineStarts(desugared.text);
        this.patchLines = lineStarts(source);
    }

    /** Whether the patch runs as written, so every position is already its own. */
    get identity(): boolean {
        return this.desugared.text === this.source;
    }

    /**
     * The patch offset `offset` reads as. Text written for the patch reads as
     * the patch text it stands before: a hoisted `const` as its name.
     */
    offset(offset: number): number {
        const copied = this.offsets.spanToPatch(offset, offset);
        if (copied) {
            return copied.start;
        }
        const next = this.desugared.segments.find(
            (s: Segment) => s.source !== null && s.start >= offset,
        );
        return next?.source ?? this.source.length;
    }

    /** The patch span `[start, end)` reads as, never shorter than empty. */
    span(start: number, end: number): { start: number; end: number } {
        const copied = this.offsets.spanToPatch(start, end);
        if (copied) {
            return copied;
        }
        const from = this.offset(start);
        const runs = this.offsets.copiedIn(start, end);
        const last = runs.at(-1);
        return {
            end: last ? Math.max(from, last.source + last.length) : from,
            start: from,
        };
    }

    /** The patch's line and column for a runtime line and column. */
    location(line: number, column: number): { line: number; column: number } {
        const runOffset =
            (this.runLines[line - 1] ?? this.desugared.text.length) +
            column -
            1 -
            (line === 1 ? FIRST_LINE_COLUMN_OFFSET : 0);
        const offset = this.offset(Math.max(runOffset, 0));
        let patchLine = 0;
        while (
            patchLine + 1 < this.patchLines.length &&
            this.patchLines[patchLine + 1] <= offset
        ) {
            patchLine++;
        }
        return {
            column:
                offset -
                this.patchLines[patchLine] +
                1 +
                (patchLine === 0 ? FIRST_LINE_COLUMN_OFFSET : 0),
            line: patchLine + 1,
        };
    }

    /** The patch's line for a runtime line, as an error message names it. */
    line(line: number): number {
        return this.location(
            line,
            line === 1 ? FIRST_LINE_COLUMN_OFFSET + 1 : 1,
        ).line;
    }
}

type Location = { line: number; column: number };

/**
 * `result`, which the patch's desugared text produced, with every position it
 * reports read back as the patch's own: module, control, scope, meter, EQ,
 * keyframes, piano roll, preview and output-choice locations, call-site keys and lines, argument
 * spans baked into module params, and interpolation spans.
 */
export function readAsPatch(
    result: DSLExecutionResult,
    positions: PatchPositions,
): DSLExecutionResult {
    if (positions.identity) {
        return result;
    }
    // Locations are shared between fields, so each moves once.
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
        // `{0, 0}` marks a value without a span.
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
    for (const module of result.patch.modules) {
        const params = module.params as Record<string, unknown>;
        const spans = params[ARGUMENT_SPANS_KEY] as
            Record<string, SourceSpan> | undefined;
        if (spans) {
            params[ARGUMENT_SPANS_KEY] = Object.fromEntries(
                Object.entries(spans).map(([name, s]) => [name, span(s)]),
            );
        }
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
        (text, atLine, withColumn, column, inParens) => {
            if (inParens !== undefined) {
                return `(line ${positions.line(Number(inParens))})`;
            }
            if (withColumn === undefined) {
                return `at line ${positions.line(Number(atLine))}`;
            }
            // An editor column: line 1's is not shifted.
            const line = Number(atLine);
            const shift = (l: number) =>
                l === 1 ? FIRST_LINE_COLUMN_OFFSET : 0;
            const at = positions.location(line, Number(column) + shift(line));
            return `at line ${at.line}, column ${at.column - shift(at.line)}`;
        },
    );
}
