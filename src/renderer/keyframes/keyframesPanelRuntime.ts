/** Per-panel state of an inline keyframe editor and what its operations need. */
import type { KeyframesPanelDef } from '../../shared/dsl/keyframesPanelTypes';
import {
    blankPanel,
    type PanelContext,
    type WritablePanel,
} from '../inlinePanel/codeWriter';
import type { ChangePhase } from '../inlinePanel/gestures';
import type { Curve } from './keyframesCurve';
import type { PenMode, PenStroke } from './keyframesPen';
import {
    type KeyframesLive,
    type RawKeyframesParams,
    viewLanes,
    wraps,
} from './keyframesModel';

/** A dragged keyframe's new place; an absent axis is left as it is. */
export interface KeyframeMove {
    position?: number;
    value?: number;
}

export interface KeyframesPanelCallbacks {
    onSelect: (index: number | null) => void;
    onLane: (lane: number) => void;
    onGrid: (division: number) => void;
    onWrap: (wrap: boolean) => void;
    /** Pen mode on or off, and what it draws. */
    onPen: (pen: PenSettings) => void;
    /** A stroke's point (`move`) or its end (`commit`, writes the code). */
    onDraw: (position: number, volts: number, phase: ChangePhase) => void;
    /** A gesture step (`move`) or its end (`commit`, flushes the code). */
    onMove: (index: number, move: KeyframeMove, phase: ChangePhase) => void;
    onAdd: (position: number, value: number) => void;
    onRemove: (index: number) => void;
    /** The curve of the segment starting at keyframe `index`. */
    onCurve: (index: number, curve: Curve, phase: ChangePhase) => void;
    onSplit: (index: number) => void;
}

/** Literals awaiting the next frame's write for one keyframe. */
export interface PendingKeyframeCode {
    value?: { lane: number; text: string };
    position?: string;
    curve?: Curve;
}

export interface PenSettings {
    on: boolean;
    mode: PenMode;
}

/** A pen stroke in progress, over the keyframes it started from. */
export interface StrokeState extends PenStroke {
    /** The keyframes as written before the stroke. */
    base: unknown[];
    /** Their resolved positions. */
    positions: number[];
}

export interface KeyframesPanel extends WritablePanel {
    def: KeyframesPanelDef;
    params: RawKeyframesParams;
    lane: number;
    selected: number | null;
    /** Grid divisions across the bar; 0 snaps nowhere. */
    grid: number;
    live: KeyframesLive | null;
    pendingCode: Map<number, PendingKeyframeCode>;
    /** The keyframes whose curve the open gesture has written. */
    curved: Set<number>;
    pen: PenSettings;
    stroke: StrokeState | null;
    callbacks: KeyframesPanelCallbacks;
}

export type KeyframesPanelContext = PanelContext<KeyframesPanel>;

/** A panel that holds no patch run's params yet. */
export function emptyKeyframesPanel(
    def: KeyframesPanelDef,
    callbacks: KeyframesPanelCallbacks,
): KeyframesPanel {
    return {
        ...blankPanel(),
        callbacks,
        curved: new Set(),
        def,
        grid: 16,
        lane: 0,
        live: null,
        params: { keyframes: [] },
        pen: { mode: 'step', on: false },
        pendingCode: new Map(),
        selected: null,
        stroke: null,
    };
}

/** What a panel draws of its keyframes. */
export function shownKeyframes({ grid, lane, live, params }: KeyframesPanel) {
    return {
        grid,
        lane,
        lanes: viewLanes(params, live),
        output: live?.value[lane] ?? null,
        playhead: live?.playhead[lane] ?? null,
        wrap: wraps(params),
    };
}
