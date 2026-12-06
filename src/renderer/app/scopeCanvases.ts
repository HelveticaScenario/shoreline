import type {
    ScopeActiveMode,
    ScopeBufferKey,
    ScopeStats,
} from '@modular/core';
import type {
    PianorollColor,
    PianorollDef,
    PianorollLiveState,
} from '../../shared/dsl/pianorollTypes';
import type { TransportSnapshot } from '../../shared/ipcTypes';
import type {
    ScopeConfigPatch,
    ScopeTimebaseLiteral,
    ScopeTriggerEditValue,
} from '@shoreline/lang';
import electronAPI from '../electronAPI';
import type { OscilloscopeView, ScopeView } from '../types/editor';
import {
    drawOscilloscope,
    readScopeColors,
    scopeBufferKeyToString,
} from './oscilloscope';
import {
    type RollColors,
    drawPianoroll,
    readRollColors,
} from './pianoroll/drawPianoroll';
import { chromeOf } from './pianoroll/pianorollChrome';
import {
    type RollFrame,
    patternFrame,
    signalFrame,
} from './pianoroll/pianorollFrame';
import { type ScopeRangeFitInput, computeAutoRange } from './scopeAutoRange';
import {
    type ScopeGroupBar,
    scopeChromeOf,
    scopeGroupBarOf,
} from './scopeChrome';

/** One poll of the engine's scope buffers, by buffer key. */
export type ScopeFrames = Map<
    string,
    { key: ScopeBufferKey; data: Float32Array; stats: ScopeStats }
>;

/** Convert raw IPC tuples from `getScopes()` into a keyed `ScopeFrames` map. */
export function toScopeFrames(
    scopeData: ReadonlyArray<[ScopeBufferKey, Float32Array, ScopeStats]>,
): ScopeFrames {
    const frames: ScopeFrames = new Map();
    for (const [bufferKey, data, stats] of scopeData) {
        frames.set(scopeBufferKeyToString(bufferKey), {
            data,
            key: bufferKey,
            stats,
        });
    }
    return frames;
}

const ACTIVE_MODE_PRIORITY: Record<ScopeActiveMode, number> = {
    arm: 3,
    roll: 0,
    single: 4,
    trig: 2,
    wait: 1,
};

function mergeActiveMode(
    a: ScopeActiveMode,
    b: ScopeActiveMode,
): ScopeActiveMode {
    return ACTIVE_MODE_PRIORITY[b] > ACTIVE_MODE_PRIORITY[a] ? b : a;
}

function aggregateActiveModes(
    modes: readonly ScopeActiveMode[],
): ScopeActiveMode {
    let best: ScopeActiveMode = 'roll';
    for (const m of modes) {
        best = mergeActiveMode(best, m);
    }
    return best;
}

function optimisticActiveMode(
    mode: 'roll' | 'trig' | 'single',
): ScopeActiveMode {
    return mode === 'single' ? 'arm' : mode;
}

function sameScopeViewConfig(
    a: OscilloscopeView,
    b: OscilloscopeView,
): boolean {
    return (
        a.range[0] === b.range[0] &&
        a.range[1] === b.range[1] &&
        Boolean(a.rangeExplicit) === Boolean(b.rangeExplicit) &&
        a.timebase === b.timebase &&
        (a.triggerMode ?? 'roll') === (b.triggerMode ?? 'roll') &&
        (a.triggerThresholdVolts ?? 0) === (b.triggerThresholdVolts ?? 0) &&
        (a.triggerSourceKey ?? null) === (b.triggerSourceKey ?? null)
    );
}

interface PaneRecord {
    canvas: HTMLCanvasElement;
    viewKey: string;
    laneKeys: string[];
}

interface ScopeViewState {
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
    /** Coalesced trigger-threshold drag IPC state. */
    dragIpcInFlight: boolean;
    dragIpcQueuedVolts: number | null;
    /** Last active mode reported to `groupBar` (for immediate chord freeze on `SINGLE`). */
    lastGroupActiveMode: ScopeActiveMode;
    /** Shared header bar for split scopes, wired once per mount. */
    groupBar: ScopeGroupBar | null;
}

interface LastPianoroll {
    frame: RollFrame;
    color: PianorollColor;
    beatsPerBar: number;
}

/**
 * The editor's scope canvases, drawn outside React from each poll of the
 * engine.
 */
export class ScopeCanvases {
    private readonly canvases = new Map<string, HTMLCanvasElement>();
    /** Registered oscilloscope panes (one per canvas). */
    private readonly panes = new Map<string, PaneRecord>();
    /** Current patch's oscilloscope view configs, by view key. */
    private readonly scopeViews = new Map<string, OscilloscopeView>();
    /** Live UI state per `.scope()` view, preserved across tab switches. */
    private readonly viewStates = new Map<string, ScopeViewState>();
    /** The piano rolls among the views, by canvas key. */
    private pianorolls = new Map<string, PianorollDef>();
    /** Each scope canvas's last draw thunk, for synchronous redraw on resize. */
    private readonly lastDrawn = new Map<string, () => void>();
    /** Each roll's last frame, so a roll redraws on resize, tab switch, or theme change while stopped. */
    private readonly lastPianorolls = new Map<string, LastPianoroll>();
    /** Pending animation-frame redraws for resized rolls, keyed by canvas key. */
    private readonly pendingRedraw = new Map<string, number>();
    /** Latest engine buffer keys seen for each pane, used for IPC actions. */
    private readonly lastBufferKeys = new Map<string, ScopeBufferKey[]>();
    /** Most recent scope frame snapshot, replayed once after batched pane registration. */
    private lastFrames: ScopeFrames | null = null;
    private replayScheduled = false;
    /** Coalesces on-demand scope fetches triggered by UI controls while paused. */
    private refreshInFlight = false;
    private refreshQueued = false;

    private createViewState(
        view: OscilloscopeView | undefined,
        prev?: ScopeViewState,
    ): ScopeViewState {
        const triggerMode = view?.triggerMode ?? 'roll';
        const range: [number, number] = view
            ? [view.range[0], view.range[1]]
            : [-5, 5];
        return {
            controlGen: (prev?.controlGen ?? 0) + 1,
            dragIpcInFlight: false,
            dragIpcQueuedVolts: null,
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

    /** Push `state`'s range, timebase, mode, and trigger roles to all mounted chrome for `viewKey`. */
    private syncViewChrome(viewKey: string, state: ScopeViewState): void {
        const siblings = this.siblingPanes(viewKey);
        if (state.rangeSettled) {
            state.groupBar?.setRange(state.range);
            for (const [, rec] of siblings) {
                scopeChromeOf(rec.canvas)?.setRange(state.range);
            }
        }
        if (state.timebaseOverride !== null) {
            state.groupBar?.setTimebase(state.timebaseOverride);
            for (const [, rec] of siblings) {
                scopeChromeOf(rec.canvas)?.setTimebase(state.timebaseOverride);
            }
        }
        if (state.triggerMode !== 'roll') {
            this.applyOptimisticMode(
                viewKey,
                optimisticActiveMode(state.triggerMode),
            );
        }
        this.syncTriggerRoles(viewKey);
    }

    /** Take the running patch's views, updating piano rolls and resetting state for changed/removed scopes. */
    setViews(views: ScopeView[]): void {
        const prev = this.pianorolls;
        const next = new Map(
            views.flatMap((view) =>
                view.pianoroll ? [[view.key, view.pianoroll] as const] : [],
            ),
        );
        const liveScopeKeys = new Set<string>();
        for (const view of views) {
            if (view.pianoroll) {
                continue;
            }
            liveScopeKeys.add(view.key);
            const prevView = this.scopeViews.get(view.key);
            this.scopeViews.set(view.key, view);
            if (prevView && !sameScopeViewConfig(prevView, view)) {
                const prevState = this.viewStates.get(view.key);
                if (prevState) {
                    prevState.controlGen++;
                }
                if (this.siblingPanes(view.key).length > 0) {
                    const nextState = this.createViewState(view, prevState);
                    this.viewStates.set(view.key, nextState);
                    this.syncViewChrome(view.key, nextState);
                } else {
                    this.viewStates.delete(view.key);
                }
            }
        }
        for (const key of Array.from(this.scopeViews.keys())) {
            if (!liveScopeKeys.has(key)) {
                const prevState = this.viewStates.get(key);
                if (prevState) {
                    prevState.controlGen++;
                }
                this.scopeViews.delete(key);
                this.viewStates.delete(key);
            }
        }
        this.pianorolls = next;
        for (const key of this.lastPianorolls.keys()) {
            if (prev.get(key) !== next.get(key)) {
                this.lastPianorolls.delete(key);
                this.cancelPendingRedraw(key);
            }
        }
    }

    /** Whether any mounted pianoroll canvas needs live module state polling. */
    hasMountedRecordedPianoroll(): boolean {
        for (const [key, def] of this.pianorolls) {
            if (
                (def.kind === 'signal' || def.trace) &&
                this.canvases.has(key)
            ) {
                return true;
            }
        }
        return false;
    }

    /** Redraw every mounted pianoroll from its last frame with current theme colors. */
    redrawPianorolls(): void {
        if (this.canvases.size === 0 || this.lastPianorolls.size === 0) {
            return;
        }
        const colors = readRollColors();
        for (const key of this.canvases.keys()) {
            this.drawLast(key, colors);
        }
    }

    /**
     * Draw the piano rolls: a pattern's at the clock's position, a signal's
     * from what its `_pianoroll` last published, as is a traced pattern's
     * trace.
     */
    drawPianorolls(
        transport: TransportSnapshot,
        moduleStates: Record<string, unknown> | null,
    ): void {
        if (this.pianorolls.size === 0) {
            return;
        }
        const colors = readRollColors();
        for (const [key, def] of this.pianorolls) {
            const canvas = this.canvases.get(key);
            if (!canvas) {
                continue;
            }
            // An untraced pattern roll's module is its `$cycle`, which
            // publishes nothing a roll reads.
            const recorded = def.kind === 'signal' || def.trace;
            const live = (
                recorded ? moduleStates?.[def.moduleId] : undefined
            ) as PianorollLiveState | undefined;
            let frame: RollFrame;
            if (def.kind === 'pattern') {
                frame = patternFrame(
                    def,
                    transport.bar + transport.barPhase,
                    live,
                );
            } else {
                if (!live) {
                    continue;
                }
                frame = signalFrame(def, live);
            }
            const beatsPerBar = transport.timeSigNumerator;
            this.cancelPendingRedraw(key);
            this.lastPianorolls.set(key, {
                beatsPerBar,
                color: def.color,
                frame,
            });
            chromeOf(canvas)?.update(frame);
            drawPianoroll(canvas, frame, {
                beatsPerBar,
                color: def.color,
                colors,
            });
        }
    }

    private siblingPanes(viewKey: string): Array<[string, PaneRecord]> {
        const siblings: Array<[string, PaneRecord]> = [];
        for (const [k, rec] of this.panes.entries()) {
            if (rec.viewKey === viewKey) {
                siblings.push([k, rec]);
            }
        }
        return siblings;
    }

    private groupBufferKeys(viewKey: string): ScopeBufferKey[] {
        const out: ScopeBufferKey[] = [];
        for (const [k] of this.siblingPanes(viewKey)) {
            const keys = this.lastBufferKeys.get(k);
            if (keys) {
                out.push(...keys);
            }
        }
        return out;
    }

    private writeConfig(viewKey: string, patch: ScopeConfigPatch): void {
        const groupBar = this.viewStates.get(viewKey)?.groupBar;
        if (groupBar?.onWriteConfig) {
            groupBar.onWriteConfig(patch);
            return;
        }
        for (const [, rec] of this.siblingPanes(viewKey)) {
            const chrome = scopeChromeOf(rec.canvas);
            if (chrome?.onWriteConfig) {
                chrome.onWriteConfig(patch);
                break;
            }
        }
    }

    private syncTriggerRoles(viewKey: string): void {
        const state = this.viewStates.get(viewKey);
        const masterLaneKey = state?.triggerSource ?? null;
        state?.groupBar?.setTriggerSource(masterLaneKey);
        const siblings = this.siblingPanes(viewKey);
        for (const [, rec] of siblings) {
            const chrome = scopeChromeOf(rec.canvas);
            if (!chrome) {
                continue;
            }
            // Non-split (overlaid) scopes own all lanes in one canvas, so keep
            // the trigger handle visible and avoid mislabeling the sole badge as SYNC.
            if (
                !masterLaneKey ||
                siblings.length <= 1 ||
                rec.laneKeys.length !== 1
            ) {
                chrome.setTriggerRole('self');
            } else {
                chrome.setTriggerRole(
                    rec.laneKeys[0] === masterLaneKey ? 'source' : 'follower',
                );
            }
        }
    }

    private applyOptimisticMode(viewKey: string, mode: ScopeActiveMode): void {
        const state = this.viewStates.get(viewKey);
        if (state) {
            state.lastGroupActiveMode = mode;
            state.groupBar?.setActiveMode(mode);
        }
        for (const [, rec] of this.siblingPanes(viewKey)) {
            scopeChromeOf(rec.canvas)?.setActiveMode(mode);
        }
    }

    private isViewDraggingTrigger(viewKey: string): boolean {
        for (const [, rec] of this.siblingPanes(viewKey)) {
            if (scopeChromeOf(rec.canvas)?.isDraggingTrigger()) {
                return true;
            }
        }
        return false;
    }

    private scheduleReplay(): void {
        if (this.replayScheduled || !this.lastFrames) {
            return;
        }
        this.replayScheduled = true;
        queueMicrotask(() => {
            this.replayScheduled = false;
            if (this.lastFrames && this.panes.size > 0) {
                this.draw(this.lastFrames);
            }
        });
    }

    private cancelPendingRedraw(key: string): void {
        const pending = this.pendingRedraw.get(key);
        if (pending !== undefined) {
            cancelAnimationFrame(pending);
            this.pendingRedraw.delete(key);
        }
    }

    private detachChrome(canvas: HTMLCanvasElement | undefined): void {
        if (!canvas) {
            return;
        }
        const chrome = chromeOf(canvas);
        if (chrome) {
            chrome.onResize = null;
        }
    }

    private drawLast(key: string, colors?: RollColors): void {
        this.cancelPendingRedraw(key);
        const canvas = this.canvases.get(key);
        const last = this.lastPianorolls.get(key);
        if (!canvas || !last) {
            return;
        }
        chromeOf(canvas)?.update(last.frame);
        drawPianoroll(canvas, last.frame, {
            beatsPerBar: last.beatsPerBar,
            color: last.color,
            colors: colors ?? readRollColors(),
        });
    }

    private scheduleRedraw(key: string): void {
        if (this.pendingRedraw.has(key)) {
            return;
        }
        const id = requestAnimationFrame(() => {
            this.pendingRedraw.delete(key);
            this.drawLast(key);
        });
        this.pendingRedraw.set(key, id);
    }

    readonly register = (key: string, canvas: HTMLCanvasElement): void => {
        const prev = this.canvases.get(key);
        if (prev && prev !== canvas) {
            this.detachChrome(prev);
        }
        this.canvases.set(key, canvas);
        const chrome = chromeOf(canvas);
        if (chrome) {
            chrome.onResize = () => this.scheduleRedraw(key);
            if (this.lastPianorolls.has(key)) {
                this.scheduleRedraw(key);
            }
        } else {
            this.cancelPendingRedraw(key);
        }
        const scopeChrome = scopeChromeOf(canvas);
        if (!scopeChrome) {
            return;
        }

        const viewKey = canvas.dataset.scopeViewKey || key;
        const laneKeys = canvas.dataset.scopeLaneKeys
            ? (JSON.parse(canvas.dataset.scopeLaneKeys) as string[])
            : [];
        this.panes.set(key, { canvas, laneKeys, viewKey });

        let state = this.viewStates.get(viewKey);
        if (!state) {
            state = this.createViewState(this.scopeViews.get(viewKey));
            this.viewStates.set(viewKey, state);
        }

        scopeChrome.onToggleTriggerMode = () => this.toggleTriggerMode(viewKey);
        scopeChrome.onToggleSingleMode = () => this.toggleSingleMode(viewKey);
        scopeChrome.onRearmSingle = () => this.rearmSingle(viewKey);
        scopeChrome.onDragTriggerThreshold = (volts) =>
            this.setTriggerThreshold(viewKey, volts);
        scopeChrome.onCommitTriggerThreshold = (volts) =>
            this.commitTriggerThreshold(viewKey, volts);
        scopeChrome.onCancelTriggerThreshold = () =>
            this.cancelTriggerThreshold(viewKey);
        scopeChrome.onAutoScale = () => this.autoScale(viewKey);
        scopeChrome.onSelectTimebase = (tb) => this.selectTimebase(viewKey, tb);
        scopeChrome.onSelectRange = (range) =>
            this.selectRange(viewKey, range, true);
        scopeChrome.onResize = () => {
            this.lastDrawn.get(key)?.();
        };

        const groupBar = scopeGroupBarOf(canvas);
        if (groupBar && state.groupBar !== groupBar) {
            state.groupBar = groupBar;
            groupBar.onAutoScale = () => this.autoScale(viewKey);
            groupBar.onSelectTimebase = (tb) =>
                this.selectTimebase(viewKey, tb);
            groupBar.onSelectRange = (range) =>
                this.selectRange(viewKey, range, true);
            groupBar.onToggleSingleMode = () => this.toggleSingleMode(viewKey);
            groupBar.onRearmSingle = () => this.rearmSingle(viewKey);
            groupBar.onSelectTriggerSource = (laneKey, spec) =>
                this.applyTriggerSource(viewKey, laneKey, spec);
        }

        this.syncViewChrome(viewKey, state);
        if (
            this.lastFrames &&
            laneKeys.some((lk) => this.lastFrames!.has(lk))
        ) {
            this.scheduleReplay();
        }
    };

    readonly unregister = (key: string): void => {
        const rec = this.panes.get(key);
        const viewKey = rec?.viewKey ?? key;
        this.cancelPendingRedraw(key);
        this.detachChrome(this.canvases.get(key));
        this.canvases.delete(key);
        this.panes.delete(key);
        this.lastDrawn.delete(key);
        this.lastBufferKeys.delete(key);
        if (this.siblingPanes(viewKey).length === 0) {
            const state = this.viewStates.get(viewKey);
            if (state) {
                state.groupBar = null;
                state.controlGen++;
            }
        }
    };

    private currentTriggerThreshold(state: ScopeViewState): number {
        return state.triggerThresholdOverride ?? state.triggerThreshold;
    }

    private triggerEditValue(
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

    /** Fetch one snapshot from the engine so UI controls redraw even when paused. */
    private refreshScopesFromEngine(): void {
        if (this.refreshInFlight) {
            this.refreshQueued = true;
            return;
        }
        this.refreshInFlight = true;
        void electronAPI.synthesizer
            .getScopes()
            .then((scopeData) => {
                if (scopeData.length > 0) {
                    this.draw(toScopeFrames(scopeData));
                }
            })
            .catch(() => {})
            .finally(() => {
                this.refreshInFlight = false;
                if (this.refreshQueued) {
                    this.refreshQueued = false;
                    this.refreshScopesFromEngine();
                }
            });
    }

    /**
     * Run a trigger/mode control IPC while suppressing stale in-flight poll
     * frames from clobbering optimistic UI state, then pull one authoritative
     * post-mutation frame (which also keeps paused scopes live).
     */
    private runControlIpc(
        viewKey: string,
        state: ScopeViewState,
        op: () => Promise<unknown>,
    ): void {
        const gen = ++state.controlGen;
        state.pendingControlOps++;
        const release = () => {
            state.pendingControlOps = Math.max(0, state.pendingControlOps - 1);
            if (
                state.pendingControlOps === 0 &&
                !state.dragIpcInFlight &&
                state.dragIpcQueuedVolts === null &&
                !this.isViewDraggingTrigger(viewKey)
            ) {
                state.triggerThresholdOverride = null;
            }
        };
        void op()
            .then(() => electronAPI.synthesizer.getScopes())
            .then((scopeData) => {
                release();
                const isCurrent =
                    this.viewStates.get(viewKey) === state &&
                    state.controlGen === gen &&
                    this.siblingPanes(viewKey).length > 0;
                if (isCurrent && scopeData.length > 0) {
                    this.draw(toScopeFrames(scopeData));
                }
            })
            .catch(() => {
                release();
            });
    }

    private flushDragThreshold(viewKey: string, state: ScopeViewState): void {
        if (state.dragIpcInFlight || state.dragIpcQueuedVolts === null) {
            return;
        }
        const volts = state.dragIpcQueuedVolts;
        state.dragIpcQueuedVolts = null;
        const bufferKeys = this.groupBufferKeys(viewKey);
        if (bufferKeys.length === 0) {
            return;
        }
        state.dragIpcInFlight = true;
        void electronAPI.synthesizer
            .setScopeTriggerThreshold(bufferKeys, volts)
            .then(() => {
                if (state.dragIpcQueuedVolts === null) {
                    this.refreshScopesFromEngine();
                }
            })
            .catch(() => {})
            .finally(() => {
                state.dragIpcInFlight = false;
                if (state.dragIpcQueuedVolts !== null) {
                    this.flushDragThreshold(viewKey, state);
                }
            });
    }

    private setTriggerThreshold(viewKey: string, volts: number): void {
        const state = this.viewStates.get(viewKey);
        if (!state) {
            return;
        }
        state.triggerThreshold = volts;
        state.triggerThresholdOverride = volts;
        state.dragIpcQueuedVolts = volts;
        this.flushDragThreshold(viewKey, state);
        if (this.lastFrames) {
            this.draw(this.lastFrames);
        }
    }

    private cancelTriggerThreshold(viewKey: string): void {
        const state = this.viewStates.get(viewKey);
        if (!state) {
            return;
        }
        state.dragIpcQueuedVolts = null;
        state.triggerThresholdOverride = null;
        this.refreshScopesFromEngine();
    }

    private commitTriggerThreshold(viewKey: string, volts: number): void {
        const state = this.viewStates.get(viewKey);
        if (!state) {
            return;
        }
        state.triggerThreshold = volts;
        state.triggerThresholdOverride = volts;
        state.dragIpcQueuedVolts = null;
        const bufferKeys = this.groupBufferKeys(viewKey);
        if (bufferKeys.length > 0) {
            this.runControlIpc(viewKey, state, () =>
                electronAPI.synthesizer.setScopeTriggerThreshold(
                    bufferKeys,
                    volts,
                ),
            );
        } else {
            state.triggerThresholdOverride = null;
        }
        if (this.lastFrames) {
            this.draw(this.lastFrames);
        }
        const mode = state.triggerMode === 'single' ? 'single' : 'trig';
        this.writeConfig(viewKey, {
            trigger: this.triggerEditValue(mode, volts),
        });
    }

    private applyTriggerMode(
        viewKey: string,
        nextMode: 'roll' | 'trig' | 'single',
    ): void {
        const state = this.viewStates.get(viewKey);
        if (!state) {
            return;
        }
        state.triggerMode = nextMode;
        this.applyOptimisticMode(viewKey, optimisticActiveMode(nextMode));
        const bufferKeys = this.groupBufferKeys(viewKey);
        if (bufferKeys.length > 0) {
            this.runControlIpc(viewKey, state, () =>
                electronAPI.synthesizer.setScopeTriggerMode(
                    bufferKeys,
                    nextMode,
                ),
            );
        }
        this.writeConfig(viewKey, {
            trigger: this.triggerEditValue(
                nextMode,
                this.currentTriggerThreshold(state),
            ),
        });
    }

    private toggleTriggerMode(viewKey: string): void {
        const state = this.viewStates.get(viewKey);
        if (!state) {
            return;
        }
        this.applyTriggerMode(
            viewKey,
            state.triggerMode === 'roll' ? 'trig' : 'roll',
        );
    }

    private toggleSingleMode(viewKey: string): void {
        const state = this.viewStates.get(viewKey);
        if (!state) {
            return;
        }
        this.applyTriggerMode(
            viewKey,
            state.triggerMode === 'single' ? 'trig' : 'single',
        );
    }

    private rearmSingle(viewKey: string): void {
        const state = this.viewStates.get(viewKey);
        if (!state) {
            return;
        }
        state.triggerMode = 'single';
        this.applyOptimisticMode(viewKey, 'arm');
        const bufferKeys = this.groupBufferKeys(viewKey);
        if (bufferKeys.length > 0) {
            this.runControlIpc(viewKey, state, () =>
                electronAPI.synthesizer.setScopeTriggerMode(bufferKeys, 'arm'),
            );
        }
    }

    private selectRange(
        viewKey: string,
        range: [number, number],
        writeToSource = false,
    ): void {
        const state = this.viewStates.get(viewKey);
        if (!state) {
            return;
        }
        state.controlGen++;
        state.range = range;
        state.rangeSettled = true;
        state.groupBar?.setRange(range);
        for (const [, rec] of this.siblingPanes(viewKey)) {
            scopeChromeOf(rec.canvas)?.setRange(range);
        }
        if (this.lastFrames) {
            this.draw(this.lastFrames);
        }
        if (writeToSource) {
            this.writeConfig(viewKey, { range });
        }
    }

    private autoScale(viewKey: string): void {
        const state = this.viewStates.get(viewKey);
        if (!state) {
            return;
        }
        const bufferKeys = this.groupBufferKeys(viewKey);
        if (bufferKeys.length === 0) {
            return;
        }

        const gen = ++state.controlGen;
        state.pendingControlOps++;
        let released = false;
        const releasePending = () => {
            if (!released) {
                released = true;
                state.pendingControlOps = Math.max(
                    0,
                    state.pendingControlOps - 1,
                );
            }
        };
        const isCurrent = () =>
            this.viewStates.get(viewKey) === state &&
            state.controlGen === gen &&
            this.siblingPanes(viewKey).length > 0;

        void electronAPI.synthesizer
            .autoScaleScope(bufferKeys)
            .then(async (result) => {
                if (!isCurrent()) {
                    return;
                }
                let timebase: ScopeTimebaseLiteral | null = null;
                if (result.division === 'beat' || result.division === 'bar') {
                    timebase = result.division;
                } else if (
                    result.ms !== undefined &&
                    Number.isFinite(result.ms) &&
                    result.ms > 0
                ) {
                    timebase = Math.max(1, Math.round(result.ms));
                }
                if (timebase !== null) {
                    state.timebaseOverride = timebase;
                    state.groupBar?.setTimebase(timebase);
                    for (const [, rec] of this.siblingPanes(viewKey)) {
                        scopeChromeOf(rec.canvas)?.setTimebase(timebase);
                    }
                }

                let trigger: ScopeTriggerEditValue | undefined;
                if (result.triggerMode === 'trig') {
                    const thresh =
                        result.triggerThreshold !== undefined &&
                        Number.isFinite(result.triggerThreshold)
                            ? Math.round(result.triggerThreshold * 100) / 100
                            : 0;
                    state.triggerMode = 'trig';
                    state.triggerThreshold = thresh;
                    state.triggerThresholdOverride = null;
                    trigger = Math.abs(thresh) < 1e-6 ? true : thresh;
                } else if (result.triggerMode === 'roll') {
                    state.triggerMode = 'roll';
                    state.triggerThresholdOverride = null;
                    trigger = false;
                }

                const rangeMin =
                    result.rangeMin !== undefined &&
                    Number.isFinite(result.rangeMin)
                        ? result.rangeMin
                        : null;
                const rangeMax =
                    result.rangeMax !== undefined &&
                    Number.isFinite(result.rangeMax)
                        ? result.rangeMax
                        : null;

                // Pull one fresh snapshot at the fitted timebase/trigger mode
                // and settle the vertical range BEFORE drawing so the canvas
                // updates in a single flicker-free pass (including while paused).
                const scopeData = await electronAPI.synthesizer.getScopes();
                if (!isCurrent()) {
                    return;
                }

                const fallbackInput = state.lastRangeInput;
                const rangeInput =
                    rangeMin !== null && rangeMax !== null
                        ? {
                              bounds: fallbackInput?.bounds ?? null,
                              isGateOrTrig:
                                  fallbackInput?.isGateOrTrig ?? false,
                              max: rangeMax,
                              min: rangeMin,
                          }
                        : fallbackInput;
                const nextRange = rangeInput
                    ? computeAutoRange(rangeInput)
                    : null;
                if (nextRange) {
                    state.range = nextRange;
                    state.rangeSettled = true;
                    state.groupBar?.setRange(nextRange);
                    for (const [, rec] of this.siblingPanes(viewKey)) {
                        scopeChromeOf(rec.canvas)?.setRange(nextRange);
                    }
                }

                releasePending();
                if (scopeData.length > 0) {
                    this.draw(toScopeFrames(scopeData));
                } else if (this.lastFrames) {
                    this.draw(this.lastFrames);
                }

                const patch: ScopeConfigPatch = {};
                if (timebase !== null) {
                    patch.timebase = timebase;
                }
                if (nextRange !== null) {
                    patch.range = nextRange;
                }
                if (trigger !== undefined) {
                    patch.trigger = trigger;
                }
                if (
                    patch.timebase !== undefined ||
                    patch.range !== undefined ||
                    patch.trigger !== undefined
                ) {
                    this.writeConfig(viewKey, patch);
                }
            })
            .catch(() => {})
            .finally(releasePending);
    }

    private selectTimebase(
        viewKey: string,
        timebase: ScopeTimebaseLiteral,
    ): void {
        const state = this.viewStates.get(viewKey);
        if (!state) {
            return;
        }
        state.controlGen++;
        state.timebaseOverride = timebase;
        state.groupBar?.setTimebase(timebase);
        for (const [, rec] of this.siblingPanes(viewKey)) {
            scopeChromeOf(rec.canvas)?.setTimebase(timebase);
        }
        const bufferKeys = this.groupBufferKeys(viewKey);
        if (bufferKeys.length > 0) {
            const req =
                typeof timebase === 'number'
                    ? electronAPI.synthesizer.setScopeTimebase(
                          bufferKeys,
                          timebase,
                          undefined,
                      )
                    : electronAPI.synthesizer.setScopeTimebase(
                          bufferKeys,
                          undefined,
                          timebase,
                      );
            void req.then(() => this.refreshScopesFromEngine()).catch(() => {});
        }
        this.writeConfig(viewKey, { timebase });
    }

    private applyTriggerSource(
        viewKey: string,
        laneKey: string | null,
        spec: string | null,
    ): void {
        const state = this.viewStates.get(viewKey);
        if (!state) {
            return;
        }
        state.triggerSource = laneKey;
        this.syncTriggerRoles(viewKey);

        const currentMode = state.triggerMode;
        const groupKeys = this.groupBufferKeys(viewKey);
        let masterKey: ScopeBufferKey | undefined;
        if (laneKey) {
            for (const [paneKey, rec] of this.siblingPanes(viewKey)) {
                if (rec.laneKeys.length === 1 && rec.laneKeys[0] === laneKey) {
                    masterKey = this.lastBufferKeys.get(paneKey)?.[0];
                    break;
                }
            }
        }
        const switchingFromRoll = Boolean(laneKey) && currentMode === 'roll';
        if (switchingFromRoll) {
            state.triggerMode = 'trig';
            this.applyOptimisticMode(viewKey, 'trig');
        }
        if (groupKeys.length > 0) {
            this.runControlIpc(viewKey, state, () => {
                const ensureTrig = switchingFromRoll
                    ? electronAPI.synthesizer.setScopeTriggerMode(
                          groupKeys,
                          'trig',
                      )
                    : Promise.resolve();
                return ensureTrig.then(() =>
                    electronAPI.synthesizer.setScopeTriggerSource(
                        groupKeys,
                        masterKey,
                    ),
                );
            });
        }

        // Keep source and engine aligned:
        // - Picking a trigger source while in ROLL switches to TRIG, so also
        //   clear any explicit `trigger: false` in code.
        // - Clearing triggerSource (`Per lane`) while triggered writes `trigger`
        //   explicitly so re-execution stays in TRIG/SINGLE rather than ROLL.
        const patch: ScopeConfigPatch = { triggerSource: spec };
        if (switchingFromRoll) {
            patch.trigger = this.triggerEditValue(
                'trig',
                this.currentTriggerThreshold(state),
            );
        } else if (!laneKey && currentMode !== 'roll') {
            patch.trigger = this.triggerEditValue(
                currentMode,
                this.currentTriggerThreshold(state),
            );
        }
        this.writeConfig(viewKey, patch);
    }

    draw(frames: ScopeFrames): void {
        this.lastFrames = frames;
        const colors = readScopeColors();

        type PaneSnapshot = {
            scopeKey: string;
            viewKey: string;
            canvas: HTMLCanvasElement;
            lanes: Float32Array[];
            triggerOffset: number[];
            displaySamples: number[];
            validStart: number[];
            validEnd: number[];
            activeMode: ScopeActiveMode[];
            envelopeMin: (Float32Array | undefined)[];
            envelopeMax: (Float32Array | undefined)[];
            msPerFrame: number;
            detectedHzs: number[];
            chordName: string | null;
            timebaseLabel: string | null;
            triggerLevel: number | null;
            min: number;
            max: number;
        };

        type GroupAgg = {
            min: number;
            max: number;
            allBounded: boolean;
            boundsLo: number;
            boundsHi: number;
            allGateOrTrig: boolean;
            activeMode: ScopeActiveMode;
            triggerLevel: number | null;
            dragging: boolean;
        };

        const snapshots: PaneSnapshot[] = [];
        const groupAggs = new Map<string, GroupAgg>();

        // Pass 1: collect each pane's frame data and aggregate vertical bounds & mode per view.
        for (const [scopeKey, rec] of this.panes.entries()) {
            const { canvas, laneKeys, viewKey } = rec;
            if (laneKeys.length === 0) {
                continue;
            }
            const lanes: Float32Array[] = [];
            const bufferKeys: ScopeBufferKey[] = [];
            const triggerOffset: number[] = [];
            const displaySamples: number[] = [];
            const validStart: number[] = [];
            const validEnd: number[] = [];
            const activeMode: ScopeActiveMode[] = [];
            const envelopeMin: (Float32Array | undefined)[] = [];
            const envelopeMax: (Float32Array | undefined)[] = [];
            let msPerFrame: number | null = null;
            const detectedHzs: number[] = [];
            let chordName: string | null = null;
            let timebaseLabel: string | null = null;
            let triggerLevel: number | null = null;
            let min = Infinity;
            let max = -Infinity;
            let allBounded = true;
            let boundsLo = Infinity;
            let boundsHi = -Infinity;
            let allGateOrTrig = true;

            for (const laneKey of laneKeys) {
                const entry = frames.get(laneKey);
                if (!entry) {
                    continue;
                }
                const { key, data, stats } = entry;
                bufferKeys.push(key);
                lanes.push(data);
                triggerOffset.push(stats.triggerOffset);
                const disp = stats.displaySamples ?? 1024;
                displaySamples.push(disp);
                validStart.push(stats.validStart ?? 0);
                validEnd.push(stats.validEnd ?? disp);
                activeMode.push(stats.activeMode ?? 'roll');
                envelopeMin.push(stats.envelopeMin);
                envelopeMax.push(stats.envelopeMax);
                if (msPerFrame === null) {
                    msPerFrame = stats.msPerFrame ?? 0;
                }
                if (stats.timebaseLabel && !timebaseLabel) {
                    timebaseLabel = stats.timebaseLabel;
                }
                if (
                    stats.triggerLevel !== undefined &&
                    Number.isFinite(stats.triggerLevel) &&
                    triggerLevel === null
                ) {
                    triggerLevel = stats.triggerLevel;
                }
                if (
                    stats.detectedHz !== undefined &&
                    Number.isFinite(stats.detectedHz) &&
                    stats.detectedHz > 0
                ) {
                    detectedHzs.push(stats.detectedHz);
                }
                if (stats.chordName && !chordName) {
                    chordName = stats.chordName;
                }
                if (Number.isFinite(stats.min) && stats.min < min) {
                    min = stats.min;
                }
                if (Number.isFinite(stats.max) && stats.max > max) {
                    max = stats.max;
                }
                if (
                    stats.bounds &&
                    Number.isFinite(stats.bounds[0]) &&
                    Number.isFinite(stats.bounds[1])
                ) {
                    boundsLo = Math.min(boundsLo, stats.bounds[0]);
                    boundsHi = Math.max(boundsHi, stats.bounds[1]);
                } else {
                    allBounded = false;
                }
                if (
                    stats.outputType !== 'gate' &&
                    stats.outputType !== 'trig'
                ) {
                    allGateOrTrig = false;
                }
            }

            if (lanes.length === 0) {
                continue;
            }
            if (!Number.isFinite(min) || !Number.isFinite(max)) {
                min = 0;
                max = 0;
            }

            this.lastBufferKeys.set(scopeKey, bufferKeys);

            let agg = groupAggs.get(viewKey);
            if (!agg) {
                agg = {
                    activeMode: 'roll',
                    allBounded: true,
                    allGateOrTrig: true,
                    boundsHi: -Infinity,
                    boundsLo: Infinity,
                    dragging: false,
                    max: -Infinity,
                    min: Infinity,
                    triggerLevel: null,
                };
                groupAggs.set(viewKey, agg);
            }
            if (min < agg.min) {
                agg.min = min;
            }
            if (max > agg.max) {
                agg.max = max;
            }
            if (!allBounded) {
                agg.allBounded = false;
            } else {
                agg.boundsLo = Math.min(agg.boundsLo, boundsLo);
                agg.boundsHi = Math.max(agg.boundsHi, boundsHi);
            }
            if (!allGateOrTrig) {
                agg.allGateOrTrig = false;
            }
            agg.activeMode = mergeActiveMode(
                agg.activeMode,
                aggregateActiveModes(activeMode),
            );
            if (triggerLevel !== null && agg.triggerLevel === null) {
                agg.triggerLevel = triggerLevel;
            }
            if (scopeChromeOf(canvas)?.isDraggingTrigger()) {
                agg.dragging = true;
            }

            snapshots.push({
                activeMode,
                canvas,
                chordName,
                detectedHzs,
                displaySamples,
                envelopeMax,
                envelopeMin,
                lanes,
                max,
                min,
                msPerFrame: msPerFrame ?? 0,
                scopeKey,
                timebaseLabel,
                triggerLevel,
                triggerOffset,
                validEnd,
                validStart,
                viewKey,
            });
        }

        // Settle steady vertical range & sync authoritative engine trigger state per view.
        for (const [viewKey, agg] of groupAggs.entries()) {
            const state = this.viewStates.get(viewKey);
            if (!state) {
                continue;
            }
            const settledBounds: [number, number] | null =
                agg.allBounded &&
                Number.isFinite(agg.boundsLo) &&
                Number.isFinite(agg.boundsHi) &&
                agg.boundsHi > agg.boundsLo
                    ? [agg.boundsLo, agg.boundsHi]
                    : null;
            state.lastRangeInput = {
                bounds: settledBounds,
                isGateOrTrig: agg.allGateOrTrig,
                max: Number.isFinite(agg.max) ? agg.max : 0,
                min: Number.isFinite(agg.min) ? agg.min : 0,
            };

            if (state.pendingControlOps === 0) {
                const observedMode: 'roll' | 'trig' | 'single' =
                    agg.activeMode === 'roll'
                        ? 'roll'
                        : agg.activeMode === 'arm' ||
                            agg.activeMode === 'single'
                          ? 'single'
                          : 'trig';
                state.triggerMode = observedMode;
                if (
                    !agg.dragging &&
                    agg.triggerLevel !== null &&
                    state.triggerThresholdOverride === null
                ) {
                    state.triggerThreshold = agg.triggerLevel;
                }
            }

            if (!state.rangeSettled) {
                state.rangeSettled = true;
                if (agg.allGateOrTrig) {
                    const gateDefault: [number, number] = [0, 5];
                    state.range = gateDefault;
                    state.groupBar?.syncRangeFromDefault(gateDefault);
                    for (const [, rec] of this.siblingPanes(viewKey)) {
                        scopeChromeOf(rec.canvas)?.syncRangeFromDefault(
                            gateDefault,
                        );
                    }
                }
            }
        }

        // Pass 2: draw every canvas with its view's shared range and per-pane stats.
        const updatedGroupBars = new Set<string>();
        for (const snap of snapshots) {
            const {
                activeMode,
                canvas,
                chordName,
                detectedHzs,
                displaySamples,
                envelopeMax,
                envelopeMin,
                lanes,
                max,
                min,
                msPerFrame,
                timebaseLabel,
                triggerLevel,
                triggerOffset,
                validEnd,
                validStart,
                viewKey,
            } = snap;
            const agg = groupAggs.get(viewKey);
            const state = this.viewStates.get(viewKey);
            const range = state?.range ?? [-5, 5];

            // Show detected pitch when single-lane or when all overlaid lanes
            // agree within 2% (stereo / unison), avoiding a misleading single
            // note readout on polyphonic chords.
            let detectedHz: number | null = null;
            if (detectedHzs.length === 1 && lanes.length === 1) {
                detectedHz = detectedHzs[0];
            } else if (detectedHzs.length > 0) {
                const ref = detectedHzs[0];
                if (
                    detectedHzs.every(
                        (hz) => Math.abs(hz - ref) / Math.max(ref, 1e-6) < 0.02,
                    )
                ) {
                    detectedHz = ref;
                }
            }

            const overrideTrig = state?.triggerThresholdOverride ?? null;
            const effectiveTriggerLevel =
                triggerLevel !== null && overrideTrig !== null
                    ? overrideTrig
                    : triggerLevel;

            const suppressModeSync = (state?.pendingControlOps ?? 0) > 0;
            const paneMode = suppressModeSync
                ? optimisticActiveMode(state!.triggerMode)
                : aggregateActiveModes(activeMode);
            const scopeChrome = scopeChromeOf(canvas);
            if (scopeChrome) {
                scopeChrome.update({
                    activeMode: paneMode,
                    // Overlaid multi-lane scopes display the chord directly in
                    // their gutter; split scopes show each pane's own note and
                    // show the group chord in the shared top bar.
                    chordName: lanes.length > 1 ? chordName : null,
                    detectedHz,
                    max,
                    min,
                    msPerFrame,
                    peakToPeak: max - min,
                    range,
                    timebaseLabel,
                    triggerLevel: effectiveTriggerLevel,
                });
            }
            const groupBar = state?.groupBar ?? null;
            if (groupBar && !updatedGroupBars.has(viewKey)) {
                updatedGroupBars.add(viewKey);
                const groupMode = suppressModeSync
                    ? optimisticActiveMode(state!.triggerMode)
                    : (agg?.activeMode ?? paneMode);
                const justFrozeGroupSingle =
                    state!.lastGroupActiveMode !== 'single' &&
                    groupMode === 'single';
                state!.lastGroupActiveMode = groupMode;
                groupBar.syncTimebaseFromStats(msPerFrame, timebaseLabel);
                groupBar.setChordName(chordName, justFrozeGroupSingle);
                groupBar.setActiveMode(groupMode);
            }

            const drawOptions = {
                colors,
                range,
                stats: {
                    activeMode,
                    displaySamples,
                    envelopeMax,
                    envelopeMin,
                    max,
                    min,
                    peakToPeak: max - min,
                    triggerLevel: effectiveTriggerLevel,
                    triggerOffset,
                    validEnd,
                    validStart,
                },
            };
            const drawNow = () => {
                drawOscilloscope(lanes, canvas, drawOptions);
            };
            this.lastDrawn.set(snap.scopeKey, drawNow);
            drawNow();
        }
    }
}
