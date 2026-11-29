/** Per-panel state of an inline keyframe editor and what its operations need. */
import type { KeyframesPanelDef } from '../../shared/dsl/keyframesPanelTypes';
import type { WriterContext } from '../inlinePanel/codeWriter';
import type { ChangePhase } from '../inlinePanel/gestures';
import type { HostedPanel } from '../inlinePanel/InlinePanelHost';
import type { AnchoredSetup } from '../inlinePanel/zoneHost';
import type { Curve } from './keyframesMath';
import type { PenMode, PenStroke } from './keyframesPen';
import type { KeyframesLive, RawKeyframesParams } from './keyframesModel';

export interface KeyframesPanelSetup extends AnchoredSetup {
    defs: KeyframesPanelDef[];
    params: Map<string, RawKeyframesParams>;
    moduleIdRemap: Record<string, string>;
    /** The panel edit sequence when the run was submitted. */
    stagedSeq: number;
}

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

/** Literals awaiting the next throttled write for one keyframe. */
export interface PendingKeyframeCode {
    value?: { lane: number; text: string };
    position?: string;
    /** Null leaves the segment straight. */
    curve?: Curve | null;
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

export interface KeyframesPanel extends HostedPanel {
    def: KeyframesPanelDef;
    params: RawKeyframesParams;
    lane: number;
    selected: number | null;
    /** Grid divisions across the bar; 0 snaps nowhere. */
    grid: number;
    live: KeyframesLive | null;
    pendingCode: Map<number, PendingKeyframeCode>;
    pen: PenSettings;
    stroke: StrokeState | null;
    /** Sequence number of the panel's latest edit. */
    lastEditSeq: number;
    callbacks: KeyframesPanelCallbacks;
}

export interface KeyframesPanelContext extends WriterContext {
    readonly setup: KeyframesPanelSetup | null;
    setModuleParam: (
        moduleId: string,
        moduleType: string,
        params: unknown,
    ) => Promise<unknown>;
    render(panel: KeyframesPanel): void;
    nextEditSeq(): number;
}

export const NOTICES = {
    missing: 'call not found in the code — run to resync',
    queued: 'edited while the patch was queued — run to resync',
    skipped: 'non-literal values stay live only',
    stale: 'code changed by hand — run to resync',
    unsupported: 'keyframes are not an array literal — live only',
};
