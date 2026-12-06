import type { ScopeActiveMode, ScopeBufferKey } from '@modular/core';
import type { ScopeConfigPatch } from '@shoreline/lang';
import type { OscilloscopeView, ScopeView } from '../types/editor';
import { scopeChromeOf } from './scopeChrome';
import {
    type PaneRecord,
    type ScopeViewState,
    createViewState,
    optimisticActiveMode,
    stateFollowsView,
} from './scopeViewState';

/**
 * The mounted oscilloscope panes and each `.scope()` view's live UI state,
 * with the chrome syncing every pane of a view shares.
 */
export class ScopeViewRegistry {
    /** Registered oscilloscope panes (one per canvas). */
    readonly panes = new Map<string, PaneRecord>();
    /** Current patch's oscilloscope view configs, by view key. */
    readonly scopeViews = new Map<string, OscilloscopeView>();
    /** Live UI state per `.scope()` view, preserved across tab switches. */
    readonly viewStates = new Map<string, ScopeViewState>();
    /** Each scope canvas's last draw thunk, for synchronous redraw on resize. */
    readonly lastDrawn = new Map<string, () => void>();
    /** Latest engine buffer keys seen for each pane, used for IPC actions. */
    readonly lastBufferKeys = new Map<string, ScopeBufferKey[]>();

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
            this.scopeViews.set(view.key, view);
            const prevState = this.viewStates.get(view.key);
            if (!prevState || stateFollowsView(prevState, view)) {
                continue;
            }
            prevState.controlGen++;
            if (this.siblingPanes(view.key).length > 0) {
                const nextState = createViewState(view, prevState);
                this.viewStates.set(view.key, nextState);
                this.resetViewChrome(view, nextState);
            } else {
                this.viewStates.delete(view.key);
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
    }

    /** Forget pane `key`, retiring its view's state once no sibling pane remains. */
    removePane(key: string): void {
        const rec = this.panes.get(key);
        const viewKey = rec?.viewKey ?? key;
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
    }

    siblingPanes(viewKey: string): Array<[string, PaneRecord]> {
        const siblings: Array<[string, PaneRecord]> = [];
        for (const [k, rec] of this.panes.entries()) {
            if (rec.viewKey === viewKey) {
                siblings.push([k, rec]);
            }
        }
        return siblings;
    }

    groupBufferKeys(viewKey: string): ScopeBufferKey[] {
        const out: ScopeBufferKey[] = [];
        for (const [k] of this.siblingPanes(viewKey)) {
            const keys = this.lastBufferKeys.get(k);
            if (keys) {
                out.push(...keys);
            }
        }
        return out;
    }

    /** Push `state`'s range, timebase, mode, and trigger roles to all mounted chrome for `viewKey`. */
    syncViewChrome(viewKey: string, state: ScopeViewState): void {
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

    /** Rebuild every mounted chrome of `view` from its config, then from `state`. */
    private resetViewChrome(
        view: ScopeView & OscilloscopeView,
        state: ScopeViewState,
    ): void {
        const rangeExplicit = Boolean(view.rangeExplicit);
        state.groupBar?.resetScale(view.timebase, view.range, rangeExplicit);
        for (const [, rec] of this.siblingPanes(view.key)) {
            scopeChromeOf(rec.canvas)?.resetScale(
                view.timebase,
                view.range,
                rangeExplicit,
            );
        }
        this.syncViewChrome(view.key, state);
    }

    writeConfig(viewKey: string, patch: ScopeConfigPatch): void {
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

    syncTriggerRoles(viewKey: string): void {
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

    applyOptimisticMode(viewKey: string, mode: ScopeActiveMode): void {
        const state = this.viewStates.get(viewKey);
        if (state) {
            state.lastGroupActiveMode = mode;
            state.groupBar?.setActiveMode(mode);
        }
        for (const [, rec] of this.siblingPanes(viewKey)) {
            scopeChromeOf(rec.canvas)?.setActiveMode(mode);
        }
    }

    isViewDraggingTrigger(viewKey: string): boolean {
        for (const [, rec] of this.siblingPanes(viewKey)) {
            if (scopeChromeOf(rec.canvas)?.isDraggingTrigger()) {
                return true;
            }
        }
        return false;
    }
}
