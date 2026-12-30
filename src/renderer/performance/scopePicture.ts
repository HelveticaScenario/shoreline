/** What the performance view shows of a `.scope()`: its panes with their
 *  readouts, and the scale and trigger the controls set as text. */
import type { ScopeActiveMode } from '@modular/core';
import {
    SCOPE_GROUP_BAR_HEIGHT,
    SCOPE_SPLIT_GAP,
    type ScopeTimebase,
} from '../../shared/dsl/scopeConstants';
import { paintOscilloscope, voltageToPlotY } from '../app/oscilloscope';
import type { ScopeCanvases } from '../app/scopeCanvases';
import {
    isSingleShot,
    modeLabel,
    modeVariant,
    type ScopeTriggerRole,
    showsTriggerLevel,
    triggerRoleOf,
} from '../app/scopeControlState';
import { formatTriggerLevel, formatVoltageTick } from '../app/scopeFormat';
import type { PaneReading } from '../app/scopeReading';
import {
    rangeOption,
    statsToTimebase,
    timebaseOption,
} from '../app/scopeScale';
import {
    ScopeChordStabilizer,
    ScopeSignalStabilizer,
    type SignalReadoutDisplay,
} from '../app/scopeSignalStabilizer';
import {
    defaultRange,
    mergeActiveMode,
    shownActiveMode,
    shownTriggerLevel,
} from '../app/scopeViewState';
import {
    type ScopePaneSpec,
    scopePaneRows,
    scopeTriggerOptions,
    scopeZoneHeights,
} from '../components/monaco/scopeZoneLayout';
import { tokens } from '../design';
import type { OscilloscopeView, ScopeView } from '../types/editor';
import type { BlockPicture } from './inlineBlocks';
import { paintText, paintWithin, textWidth } from './paintText';

const SIDE_WIDTH = 20;
const TICKS_WIDTH = 46;
const READOUT_WIDTH = 128;
const READOUT_PADDING = 8;
const READOUT_ROW = 13;
/** The readout of a pane too narrow for more than its mode. */
const MODE_WIDTH = 54;
/** The widths from which the editor's panes show the pitch and stats, and the
 *  voltage ticks. */
const MIN_WIDTH_WITH_STATS = 234;
const MIN_WIDTH_WITH_TICKS = 148;
/** Distance from a pane's edge to the middle of its top and bottom ticks. */
const TICK_INSET = 9;

const { accent, border, status, text, viz } = tokens.color;

const MODE_COLORS = {
    'primary-soft': accent.primary,
    secondary: text.secondary,
    warning: status.warning,
} as const;

/** A readout worked out once for each of the engine's frames, however often
 *  the view repaints it. */
class Readout<T> {
    private shown: { data: Float32Array | undefined; value: T } | null = null;

    constructor(
        private readonly update: (
            reading: PaneReading | null,
            nowMs: number,
        ) => T,
    ) {}

    read(reading: PaneReading | null): T {
        const data = reading?.lanes[0].data;
        if (this.shown === null || this.shown.data !== data) {
            const value = this.update(reading, performance.now());
            this.shown = { data, value };
        }
        return this.shown.value;
    }
}

function signalReadout(): Readout<SignalReadoutDisplay> {
    const signal = new ScopeSignalStabilizer();
    return new Readout((reading, nowMs) =>
        signal.update(
            {
                chordName:
                    reading && reading.lanes.length > 1
                        ? reading.chordName
                        : null,
                detectedHz: reading?.detectedHz ?? null,
            },
            nowMs,
        ),
    );
}

function chordReadout(): Readout<string | null> {
    const chord = new ScopeChordStabilizer();
    return new Readout((reading, nowMs) =>
        chord.update(reading?.chordName ?? null, nowMs),
    );
}

/** The readouts of one view's panes, held steady from frame to frame. */
export class ScopeReadouts {
    readonly chord = chordReadout();
    private readonly signals = new Map<string, Readout<SignalReadoutDisplay>>();

    signal(paneKey: string): Readout<SignalReadoutDisplay> {
        const signal = this.signals.get(paneKey) ?? signalReadout();
        this.signals.set(paneKey, signal);
        return signal;
    }
}

interface Pane {
    spec: ScopePaneSpec;
    reading: PaneReading | null;
    mode: ScopeActiveMode;
    role: ScopeTriggerRole;
    triggerLevel: number | null;
    range: [number, number];
    /** The timebase and range, or null when the group bar shows them. */
    scale: string | null;
}

function rangeText(range: [number, number]): string {
    const { bipolar, label } = rangeOption(range);
    if (label.includes('..')) return label;
    return bipolar ? `±${label}` : `0..${label}`;
}

function timebaseText(
    set: ScopeTimebase | null | undefined,
    reading: PaneReading | null,
): string {
    const timebase =
        set ??
        (reading && statsToTimebase(reading.msPerFrame, reading.timebaseLabel));
    return timebase === null ? '' : timebaseOption(timebase).label;
}

function paintTicks(
    ctx: CanvasRenderingContext2D,
    [low, high]: [number, number],
    right: number,
    height: number,
): void {
    const tick = (volts: number, y: number) =>
        paintText(ctx, formatVoltageTick(volts), right, y, {
            align: 'right',
            color: text.tertiary,
        });
    tick(high, TICK_INSET);
    tick(low, height - TICK_INSET);
    const zeroY = voltageToPlotY(0, low, high, height);
    if (
        low < 0 &&
        high > 0 &&
        zeroY >= 2 * TICK_INSET &&
        height - zeroY >= 2 * TICK_INSET
    ) {
        tick(0, zeroY);
    }
}

function paintTrigger(
    ctx: CanvasRenderingContext2D,
    level: number,
    [low, high]: [number, number],
    height: number,
): void {
    const inView = Math.max(low, Math.min(high, level));
    const y = voltageToPlotY(inView, low, high, height);
    ctx.fillStyle = viz.scopeTrigger;
    ctx.beginPath();
    ctx.moveTo(0, y - 4.5);
    ctx.lineTo(6, y);
    ctx.lineTo(0, y + 4.5);
    ctx.fill();
    // Above the line, unless that is past the top of the pane.
    paintText(ctx, formatTriggerLevel(level), 10, y < 16 ? y + 8 : y - 8, {
        color: viz.scopeTrigger,
    });
}

function paintReadout(
    ctx: CanvasRenderingContext2D,
    { mode, reading, role, scale, spec }: Pane,
    readouts: ScopeReadouts,
    readoutWidth: number,
    height: number,
): void {
    const paintMode = (midY: number) => {
        const color = MODE_COLORS[modeVariant(mode, role)];
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(READOUT_PADDING + 2.5, midY, 2.5, 0, 2 * Math.PI);
        ctx.fill();
        paintText(ctx, modeLabel(mode, role), READOUT_PADDING + 10, midY, {
            bold: true,
            color,
        });
    };
    if (readoutWidth < READOUT_WIDTH) {
        paintMode(height / 2);
        return;
    }
    const signal = readouts.signal(spec.key).read(reading);
    const width = READOUT_WIDTH - 2 * READOUT_PADDING;
    const volts = (value: number | undefined) =>
        value === undefined ? '—' : `${value.toFixed(2)}v`;
    const stats: [string, string][] = [
        ['min', volts(reading?.min)],
        ['max', volts(reading?.max)],
        ['p-p', volts(reading ? reading.max - reading.min : undefined)],
    ];
    const rows = 2 + stats.length + (scale === null ? 0 : 1);
    let y = (height - (rows - 1) * READOUT_ROW) / 2;
    paintMode(y);
    // A split scope's bar says so for all its panes.
    if (scale !== null && isSingleShot(mode)) {
        paintText(ctx, 'Single', READOUT_PADDING + width, y, {
            align: 'right',
            color: status.warning,
        });
    }
    y += READOUT_ROW;
    paintText(ctx, signal.text, READOUT_PADDING, y, {
        color: signal.state === 'detected' ? accent.primary : text.muted,
        maxWidth: width,
    });
    for (const [label, value] of stats) {
        y += READOUT_ROW;
        paintText(ctx, label, READOUT_PADDING, y, { color: text.tertiary });
        paintText(ctx, value, READOUT_PADDING + width, y, {
            align: 'right',
            color: text.primary,
        });
    }
    if (scale !== null) {
        paintText(ctx, scale, READOUT_PADDING, y + READOUT_ROW, {
            color: text.secondary,
            maxWidth: width,
        });
    }
}

function paintPane(
    ctx: CanvasRenderingContext2D,
    pane: Pane,
    readouts: ScopeReadouts,
    width: number,
    height: number,
): void {
    const { mode, range, reading, role, spec, triggerLevel } = pane;
    const divider = (x: number) => {
        ctx.fillStyle = border.subtle;
        ctx.fillRect(x, 0, 1, height);
    };
    let left = 0;
    if (spec.sideLabel) {
        paintText(ctx, spec.sideLabel, SIDE_WIDTH / 2, height / 2, {
            align: 'center',
            bold: true,
            color: spec.sideLabel === 'L' ? accent.primary : viz.scopeLanes[0],
            size: 'sm',
        });
        left += SIDE_WIDTH;
        divider(left - 1);
    }
    if (width >= MIN_WIDTH_WITH_TICKS) {
        left += TICKS_WIDTH;
        paintTicks(ctx, range, left - 4, height);
    }
    const readoutWidth =
        width >= MIN_WIDTH_WITH_STATS ? READOUT_WIDTH : MODE_WIDTH;
    const right = width - readoutWidth;
    paintWithin(ctx, left, 0, right - left, height, () => {
        paintOscilloscope(
            ctx,
            { height, pixelRatio: 1, width: right - left },
            reading?.lanes ?? [],
            { range, triggerLevel },
        );
        if (triggerLevel !== null && showsTriggerLevel(mode, role)) {
            paintTrigger(ctx, triggerLevel, range, height);
        }
    });
    paintWithin(ctx, right, 0, readoutWidth, height, () => {
        divider(0);
        paintReadout(ctx, pane, readouts, readoutWidth, height);
    });
}

/** The chord across the lanes of a split scope, then the scale its panes share. */
function paintGroupBar(
    ctx: CanvasRenderingContext2D,
    chord: string | null,
    facts: readonly [string, string][],
    width: number,
): void {
    const midY = SCOPE_GROUP_BAR_HEIGHT / 2;
    let right = width - READOUT_PADDING;
    for (const [label, value] of facts.toReversed()) {
        right -= paintText(ctx, value, right, midY, {
            align: 'right',
            color: text.primary,
        });
        right -= textWidth(ctx, label, {}) + 6;
        paintText(ctx, label, right, midY, { color: text.tertiary });
        right -= 16;
    }
    paintText(ctx, chord ?? '', READOUT_PADDING, midY, {
        bold: true,
        color: accent.primary,
        maxWidth: right - READOUT_PADDING,
        size: 'sm',
    });
    ctx.fillStyle = border.subtle;
    ctx.fillRect(0, SCOPE_GROUP_BAR_HEIGHT - 1, width, 1);
}

export function scopePicture(
    view: ScopeView & OscilloscopeView,
    canvases: ScopeCanvases,
    readouts: ScopeReadouts,
): BlockPicture {
    const state = canvases.stateOf(view.key);
    const rows = scopePaneRows(view);
    const isSplit = rows.flat().length > 1;
    const heights = scopeZoneHeights(
        { ...view, height: state?.height ?? view.height },
        rows.length,
        isSplit,
    );
    return {
        height: () => heights.initialHeight,
        paint: (ctx, width, height) => {
            const readings = rows
                .flat()
                .map(({ laneKeys }) => canvases.read(laneKeys));
            const read = readings.filter((reading) => reading !== null);
            const onlyGates =
                read.length > 0 && read.every((r) => r.allGateOrTrig);
            const range = state?.rangeSettled
                ? state.range
                : defaultRange(view, onlyGates);
            const timebase = timebaseText(
                state?.timebaseOverride ?? view.timebase,
                read[0] ?? null,
            );
            const source = state
                ? state.triggerSource
                : (view.triggerSourceKey ?? null);

            let y = 0;
            if (isSplit) {
                const sourceLabel = scopeTriggerOptions(rows).find(
                    ({ laneKey }) => laneKey === source,
                )?.label;
                const mode = shownActiveMode(
                    state,
                    read.reduce<ScopeActiveMode>(
                        (merged, r) => mergeActiveMode(merged, r.mode),
                        'roll',
                    ),
                );
                const facts: [string, string][] = [
                    ['Timebase', timebase],
                    ['Range', rangeText(range)],
                ];
                if (mode !== 'roll') {
                    const from = sourceLabel ?? 'Per lane';
                    facts.push([
                        'Trigger',
                        isSingleShot(mode) ? `${from} · Single` : from,
                    ]);
                }
                const chord = readouts.chord.read(read[0] ?? null);
                paintGroupBar(ctx, chord, facts, width);
                y += SCOPE_GROUP_BAR_HEIGHT;
            }

            const rowHeights = heights.rowHeights(height);
            let paneIndex = 0;
            rows.forEach((row, r) => {
                const paneWidth =
                    (width - (row.length - 1) * SCOPE_SPLIT_GAP) / row.length;
                row.forEach((spec, column) => {
                    const reading = readings[paneIndex++];
                    const pane: Pane = {
                        mode: shownActiveMode(state, reading?.mode ?? 'roll'),
                        range,
                        reading,
                        role: triggerRoleOf(source, spec.laneKeys, isSplit),
                        scale: isSplit
                            ? null
                            : [timebase, rangeText(range)]
                                  .filter(Boolean)
                                  .join(' · '),
                        spec,
                        triggerLevel: shownTriggerLevel(
                            state,
                            reading?.triggerLevel ?? null,
                        ),
                    };
                    paintWithin(
                        ctx,
                        column * (paneWidth + SCOPE_SPLIT_GAP),
                        y,
                        paneWidth,
                        rowHeights[r],
                        () =>
                            paintPane(
                                ctx,
                                pane,
                                readouts,
                                paneWidth,
                                rowHeights[r],
                            ),
                    );
                });
                y += rowHeights[r] + SCOPE_SPLIT_GAP;
            });
        },
    };
}
