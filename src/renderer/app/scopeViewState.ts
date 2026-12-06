import type { ScopeActiveMode } from '@modular/core';
import type {
    ScopeTimebaseLiteral,
    ScopeTriggerEditValue,
} from '@shoreline/lang';
import type { OscilloscopeView } from '../types/editor';
import type { ScopeRangeFitInput } from './scopeAutoRange';
import type { ScopeGroupBar } from './scopeGroupBar';

const ACTIVE_MODE_PRIORITY: Record<ScopeActiveMode, number> = {
    arm: 3,
    roll: 0,
    single: 4,
    trig: 2,
    wait: 1,
};

export function mergeActiveMode(
    a: ScopeActiveMode,
    b: ScopeActiveMode,
): ScopeActiveMode {
    return ACTIVE_MODE_PRIORITY[b] > ACTIVE_MODE_PRIORITY[a] ? b : a;
}

export function aggregateActiveModes(
    modes: readonly ScopeActiveMode[],
): ScopeActiveMode {
    let best: ScopeActiveMode = 'roll';
    for (const m of modes) {
        best = mergeActiveMode(best, m);
    }
    return best;
}

export function optimisticActiveMode(
    mode: 'roll' | 'trig' | 'single',
): ScopeActiveMode {
    return mode === 'single' ? 'arm' : mode;
}

/** The range a scope of only gates and triggers settles on when `range` is unset. */
export const GATE_DEFAULT_RANGE: [number, number] = [0, 5];

/**
 * Whether `state` shows the range, timebase and trigger `view` configures,
 * so the state may outlive the run that produced `view`.
 */
export function stateFollowsView(
    state: ScopeViewState,
    view: OscilloscopeView,
): boolean {
    const range =
        !view.rangeExplicit &&
        state.rangeSettled &&
        state.lastRangeInput?.isGateOrTrig
            ? GATE_DEFAULT_RANGE
            : view.range;
    return (
        state.range[0] === range[0] &&
        state.range[1] === range[1] &&
        (state.rangeSettled || !view.rangeExplicit) &&
        state.timebaseOverride === (view.timebase ?? null) &&
        state.triggerMode === (view.triggerMode ?? 'roll') &&
        state.triggerThreshold === (view.triggerThresholdVolts ?? 0) &&
        state.triggerSource === (view.triggerSourceKey ?? null)
    );
}

export interface PaneRecord {
    canvas: HTMLCanvasElement;
    viewKey: string;
    laneKeys: string[];
}

export interface ScopeViewState {
    /** Active vertical range shared across all split panes. */
    range: [number, number];
    /** Whether the initial default range (e.g. [0, 5] for Gate/Trig) has settled. */
    rangeSettled: boolean;
    /** Explicit UI timebase override preserved across tab switches. */
    timebaseOverride: ScopeTimebaseLiteral | null;
    /** Latest observed signal extremes for fallback Auto range fitting. */
    lastRangeInput: ScopeRangeFitInput | null;
    /** Active trigger mode (`roll`, `trig`, or `single`). */
    triggerMode: 'roll' | 'trig' | 'single';
    /** Active trigger threshold in volts. */
    triggerThreshold: number;
    /** Live dragged/pending threshold override so canvas line tracks with zero lag. */
    triggerThresholdOverride: number | null;
    /** Active master trigger laneKey (`null` when independent per-lane triggers). */
    triggerSource: string | null;
    /** Incremented on every control action or view reset to drop stale async completions. */
    controlGen: number;
    /** In-flight trigger mode/threshold/source IPC mutations suppressing stale poll sync. */
    pendingControlOps: number;
    /** Coalesced trigger-threshold drag IPC: the request in flight and the next value. */
    dragIpc: Promise<void> | null;
    dragIpcQueuedVolts: number | null;
    /** Threshold before the current drag, restored if the drag is cancelled. */
    dragStartThreshold: number | null;
    /** Last active mode reported to `groupBar` (for immediate chord freeze on `SINGLE`). */
    lastGroupActiveMode: ScopeActiveMode;
    /** Shared header bar for split scopes, wired once per mount. */
    groupBar: ScopeGroupBar | null;
}

export function createViewState(
    view: OscilloscopeView | undefined,
    prev?: ScopeViewState,
): ScopeViewState {
    const triggerMode = view?.triggerMode ?? 'roll';
    const range: [number, number] = view
        ? [view.range[0], view.range[1]]
        : [-5, 5];
    return {
        controlGen: (prev?.controlGen ?? 0) + 1,
        dragIpc: null,
        dragIpcQueuedVolts: null,
        dragStartThreshold: null,
        groupBar: prev?.groupBar ?? null,
        lastGroupActiveMode: optimisticActiveMode(triggerMode),
        lastRangeInput: prev?.lastRangeInput ?? null,
        pendingControlOps: 0,
        range,
        rangeSettled: Boolean(view?.rangeExplicit),
        timebaseOverride: view?.timebase ?? null,
        triggerMode,
        triggerSource: view?.triggerSourceKey ?? null,
        triggerThreshold: view?.triggerThresholdVolts ?? 0,
        triggerThresholdOverride: null,
    };
}

export function currentTriggerThreshold(state: ScopeViewState): number {
    return state.triggerThresholdOverride ?? state.triggerThreshold;
}

export function triggerEditValue(
    mode: 'roll' | 'trig' | 'single',
    thresh: number,
): ScopeTriggerEditValue {
    if (mode === 'roll') {
        return false;
    }
    if (mode === 'single') {
        return Math.abs(thresh) < 1e-6 ? 'single' : ['single', thresh];
    }
    return Math.abs(thresh) < 1e-6 ? true : thresh;
}
