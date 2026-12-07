import type { ScopeActiveMode, ScopeBufferKey } from '@modular/core';
import type { ScopeConfigPatch } from '@shoreline/lang';
import type { ScopeTimebase } from '../../shared/dsl/scopeConstants';
import type { OscilloscopeView, ScopeView } from '../types/editor';
import { drawOscilloscope, readScopeColors } from './oscilloscope';
import type { ScopeChrome } from './scopeChrome';
import {
    GATE_DEFAULT_RANGE,
    type PaneRecord,
    type ScopeViewState,
    type ScopeZoneHeight,
    createViewState,
    optimisticActiveMode,
    stateFollowsView,
} from './scopeViewState';

interface ScopeViewEntry {
    config?: OscilloscopeView;
    state: ScopeViewState | null;
    panes: Map<string, PaneRecord>;
}

/**
 * The mounted oscilloscope panes and each `.scope()` view's live UI state,
 * with the chrome syncing every pane of a view shares.
 */
export class ScopeViewRegistry {
    /** Every mounted pane indexed by its canvas key for O(1) lookup and iteration. */
    readonly panes = new Map<string, PaneRecord>();
    /** Per-view config, live state, and mounted panes indexed by view key. */
    private readonly entries = new Map<string, ScopeViewEntry>();

    private ensureEntry(viewKey: string): ScopeViewEntry {
        let entry = this.entries.get(viewKey);
        if (!entry) {
            entry = { panes: new Map(), state: null };
            this.entries.set(viewKey, entry);
        }
        return entry;
    }

    getState(viewKey: string): ScopeViewState | undefined {
        return this.entries.get(viewKey)?.state ?? undefined;
    }

    hasMountedPanes(viewKey: string): boolean {
        const entry = this.entries.get(viewKey);
        return Boolean(entry && entry.panes.size > 0);
    }

    panesOf(viewKey: string): IterableIterator<PaneRecord> {
        return (this.entries.get(viewKey)?.panes ?? EMPTY_PANES).values();
    }

    /** Mount a pane and ensure its view has live state, returning that state. */
    addPane(pane: {
        key: string;
        canvas: HTMLCanvasElement;
        chrome: ScopeChrome;
        viewKey: string;
        laneKeys: string[];
        zoneHeight?: ScopeZoneHeight;
    }): ScopeViewState {
        const entry = this.ensureEntry(pane.viewKey);
        const { zoneHeight, ...paneFields } = pane;
        const record: PaneRecord = {
            ...paneFields,
            lastBufferKeys: [],
            lastDraw: null,
        };
        this.panes.set(pane.key, record);
        entry.panes.set(pane.key, record);
        if (!entry.state) {
            entry.state = createViewState(entry.config);
        }
        pane.chrome.onResize = () => this.redrawPane(pane.key);
        if (zoneHeight) {
            zoneHeight.onCommit = (height) => {
                const state = this.getState(pane.viewKey);
                if (state) {
                    state.height = height;
                }
            };
            if (entry.state.height !== null) {
                zoneHeight.apply(entry.state.height);
            }
        }
        return entry.state;
    }

    /** Redraw a single pane synchronously from its last frame with current theme colors. */
    redrawPane(key: string): void {
        const rec = this.panes.get(key);
        if (!rec?.lastDraw) {
            return;
        }
        drawOscilloscope(rec.lastDraw.lanes, rec.canvas, {
            colors: readScopeColors(),
            range: rec.lastDraw.range,
            triggerLevel: rec.lastDraw.triggerLevel,
        });
    }

    /**
     * Take the running patch's scope views, resetting the state of removed
     * ones and of any whose state no longer matches the code that ran.
     */
    setViews(views: ScopeView[]): void {
        const liveScopeKeys = new Set<string>();
        for (const view of views) {
            if (view.pianoroll) {
                continue;
            }
            liveScopeKeys.add(view.key);
            const entry = this.ensureEntry(view.key);
            entry.config = view;
            const prevState = entry.state;
            if (!prevState || stateFollowsView(prevState, view)) {
                continue;
            }
            prevState.controlGen++;
            if (entry.panes.size > 0) {
                const nextState = createViewState(view, prevState);
                entry.state = nextState;
                this.resetViewChrome(view, nextState);
            } else {
                entry.state = null;
            }
        }
        for (const [key, entry] of Array.from(this.entries.entries())) {
            if (!liveScopeKeys.has(key)) {
                if (entry.state) {
                    entry.state.controlGen++;
                }
                entry.config = undefined;
                entry.state = null;
                if (entry.panes.size === 0) {
                    this.entries.delete(key);
                }
            }
        }
    }

    /** Forget pane `key`, retiring its view's state once no sibling pane remains. */
    removePane(key: string): void {
        const rec = this.panes.get(key);
        if (!rec) {
            return;
        }
        rec.chrome.onResize = null;
        this.panes.delete(key);
        const entry = this.entries.get(rec.viewKey);
        if (!entry) {
            return;
        }
        entry.panes.delete(key);
        if (entry.panes.size === 0) {
            if (entry.state) {
                entry.state.groupBar = null;
                entry.state.controlGen++;
            }
            if (!entry.config) {
                this.entries.delete(rec.viewKey);
            }
        }
    }

    groupBufferKeys(viewKey: string): ScopeBufferKey[] {
        const out: ScopeBufferKey[] = [];
        for (const rec of this.panesOf(viewKey)) {
            if (rec.lastBufferKeys.length > 0) {
                out.push(...rec.lastBufferKeys);
            }
        }
        return out;
    }

    setViewRange(
        viewKey: string,
        range: [number, number],
        fromDefault = false,
    ): void {
        const state = this.getState(viewKey);
        if (!state) {
            return;
        }
        state.range = range;
        state.rangeSettled = true;
        if (fromDefault) {
            state.groupBar?.syncRangeFromDefault(range);
            for (const rec of this.panesOf(viewKey)) {
                rec.chrome.syncRangeFromDefault(range);
            }
        } else {
            state.groupBar?.setRange(range);
            for (const rec of this.panesOf(viewKey)) {
                rec.chrome.setRange(range);
            }
        }
    }

    /**
     * Settle `viewKey`'s unset range on the `gate` or `signal` default. A range
     * already settled on the other default is replaced on every chrome.
     */
    settleDefaultRange(viewKey: string, autoRange: 'gate' | 'signal'): void {
        const entry = this.entries.get(viewKey);
        const state = entry?.state;
        if (!state) {
            return;
        }
        const resettle = state.autoRange !== null;
        state.autoRange = autoRange;
        if (autoRange === 'gate') {
            this.setViewRange(viewKey, GATE_DEFAULT_RANGE, !resettle);
        } else if (resettle) {
            const range = entry.config?.range ?? [-5, 5];
            this.setViewRange(viewKey, [range[0], range[1]]);
        } else {
            state.rangeSettled = true;
        }
    }

    setViewTimebase(viewKey: string, timebase: ScopeTimebase): void {
        const state = this.getState(viewKey);
        if (!state) {
            return;
        }
        state.timebaseOverride = timebase;
        state.groupBar?.setTimebase(timebase);
        for (const rec of this.panesOf(viewKey)) {
            rec.chrome.setTimebase(timebase);
        }
    }

    /** Push `state`'s range, timebase, mode, and trigger roles to all mounted chrome for `viewKey`. */
    syncViewChrome(viewKey: string, state: ScopeViewState): void {
        if (state.rangeSettled) {
            this.setViewRange(viewKey, state.range);
        }
        if (state.timebaseOverride !== null) {
            this.setViewTimebase(viewKey, state.timebaseOverride);
        }
        if (state.triggerMode !== 'roll') {
            this.applyOptimisticMode(
                viewKey,
                optimisticActiveMode(state.triggerMode),
            );
        }
        this.syncTriggerRoles(viewKey);
    }

    /** Rebuild every mounted chrome of `view` from its config, then from `state`. */
    private resetViewChrome(
        view: ScopeView & OscilloscopeView,
        state: ScopeViewState,
    ): void {
        const rangeExplicit = Boolean(view.rangeExplicit);
        state.groupBar?.resetScale(view.timebase, view.range, rangeExplicit);
        for (const rec of this.panesOf(view.key)) {
            rec.chrome.resetScale(view.timebase, view.range, rangeExplicit);
        }
        this.syncViewChrome(view.key, state);
    }

    writeConfig(viewKey: string, patch: ScopeConfigPatch): void {
        for (const rec of this.panesOf(viewKey)) {
            if (rec.chrome.onWriteConfig) {
                rec.chrome.onWriteConfig(patch);
                return;
            }
        }
    }

    syncTriggerRoles(viewKey: string): void {
        const entry = this.entries.get(viewKey);
        if (!entry) {
            return;
        }
        const masterLaneKey = entry.state?.triggerSource ?? null;
        entry.state?.groupBar?.setTriggerSource(masterLaneKey);
        const isMultiPane = entry.panes.size > 1;
        for (const rec of entry.panes.values()) {
            // Non-split (overlaid) scopes own all lanes in one canvas, so keep
            // the trigger handle visible and avoid mislabeling the sole badge as SYNC.
            if (!masterLaneKey || !isMultiPane || rec.laneKeys.length !== 1) {
                rec.chrome.setTriggerRole('self');
            } else {
                rec.chrome.setTriggerRole(
                    rec.laneKeys[0] === masterLaneKey ? 'source' : 'follower',
                );
            }
        }
    }

    applyOptimisticMode(viewKey: string, mode: ScopeActiveMode): void {
        const state = this.getState(viewKey);
        if (state) {
            state.lastGroupActiveMode = mode;
            state.groupBar?.setActiveMode(mode);
        }
        for (const rec of this.panesOf(viewKey)) {
            rec.chrome.setActiveMode(mode);
        }
    }

    isViewDraggingTrigger(viewKey: string): boolean {
        for (const rec of this.panesOf(viewKey)) {
            if (rec.chrome.isDraggingTrigger()) {
                return true;
            }
        }
        return false;
    }
}

const EMPTY_PANES = new Map<string, PaneRecord>();
