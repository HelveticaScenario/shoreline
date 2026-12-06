import type { ScopeBufferKey } from '@modular/core';
import type { ScopeConfigPatch, ScopeTimebaseLiteral } from '@shoreline/lang';
import electronAPI from '../electronAPI';
import { autoScaleView } from './scopeAutoScale';
import { type ScopeChrome, scopeChromeOf } from './scopeChrome';
import { type ScopeDrawTarget, toScopeFrames } from './scopeFrames';
import type { ScopeGroupBar } from './scopeGroupBar';
import type { ScopeViewRegistry } from './scopeViewRegistry';
import {
    type ScopeViewState,
    currentTriggerThreshold,
    optimisticActiveMode,
    triggerEditValue,
} from './scopeViewState';

/**
 * A scope view's trigger, range, and timebase controls: optimistic chrome
 * updates, engine IPC, and the source edits that keep the patch in step.
 */
export class ScopeControls {
    private readonly views: ScopeViewRegistry;
    private readonly target: ScopeDrawTarget;
    /** Coalesces on-demand scope fetches triggered by UI controls while paused. */
    private refreshInFlight = false;
    private refreshQueued = false;

    constructor(views: ScopeViewRegistry, target: ScopeDrawTarget) {
        this.views = views;
        this.target = target;
    }

    /** Route a pane's chrome controls to `viewKey`. */
    bindChrome(viewKey: string, chrome: ScopeChrome): void {
        chrome.onToggleTriggerMode = () => this.toggleTriggerMode(viewKey);
        chrome.onToggleSingleMode = () => this.toggleSingleMode(viewKey);
        chrome.onRearmSingle = () => this.rearmSingle(viewKey);
        chrome.onDragTriggerThreshold = (volts) =>
            this.setTriggerThreshold(viewKey, volts);
        chrome.onCommitTriggerThreshold = (volts) =>
            this.commitTriggerThreshold(viewKey, volts);
        chrome.onCancelTriggerThreshold = () =>
            this.cancelTriggerThreshold(viewKey);
        chrome.onAutoScale = () => this.autoScale(viewKey);
        chrome.onSelectTimebase = (tb) => this.selectTimebase(viewKey, tb);
        chrome.onSelectRange = (range) =>
            this.selectRange(viewKey, range, true);
    }

    /** Route a split view's shared header bar to `viewKey`. */
    bindGroupBar(viewKey: string, groupBar: ScopeGroupBar): void {
        groupBar.onAutoScale = () => this.autoScale(viewKey);
        groupBar.onSelectTimebase = (tb) => this.selectTimebase(viewKey, tb);
        groupBar.onSelectRange = (range) =>
            this.selectRange(viewKey, range, true);
        groupBar.onToggleSingleMode = () => this.toggleSingleMode(viewKey);
        groupBar.onRearmSingle = () => this.rearmSingle(viewKey);
        groupBar.onSelectTriggerSource = (laneKey, spec) =>
            this.applyTriggerSource(viewKey, laneKey, spec);
    }

    private autoScale(viewKey: string): void {
        autoScaleView(this.views, this.target, viewKey);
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
                    this.target.draw(toScopeFrames(scopeData));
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
                state.dragIpc === null &&
                state.dragIpcQueuedVolts === null &&
                !this.views.isViewDraggingTrigger(viewKey)
            ) {
                state.triggerThresholdOverride = null;
            }
        };
        void op()
            .then(() => electronAPI.synthesizer.getScopes())
            .then((scopeData) => {
                release();
                const isCurrent =
                    this.views.viewStates.get(viewKey) === state &&
                    state.controlGen === gen &&
                    this.views.siblingPanes(viewKey).length > 0;
                if (isCurrent && scopeData.length > 0) {
                    this.target.draw(toScopeFrames(scopeData));
                }
            })
            .catch(() => {
                release();
            });
    }

    private flushDragThreshold(viewKey: string, state: ScopeViewState): void {
        if (state.dragIpc !== null || state.dragIpcQueuedVolts === null) {
            return;
        }
        const volts = state.dragIpcQueuedVolts;
        state.dragIpcQueuedVolts = null;
        const bufferKeys = this.views.groupBufferKeys(viewKey);
        if (bufferKeys.length === 0) {
            return;
        }
        state.dragIpc = electronAPI.synthesizer
            .setScopeTriggerThreshold(bufferKeys, volts)
            .then(() => {
                if (state.dragIpcQueuedVolts === null) {
                    this.refreshScopesFromEngine();
                }
            })
            .catch(() => {})
            .finally(() => {
                state.dragIpc = null;
                if (state.dragIpcQueuedVolts !== null) {
                    this.flushDragThreshold(viewKey, state);
                }
            });
    }

    private setTriggerThreshold(viewKey: string, volts: number): void {
        const state = this.views.viewStates.get(viewKey);
        if (!state) {
            return;
        }
        state.dragStartThreshold ??= state.triggerThreshold;
        state.triggerThreshold = volts;
        state.triggerThresholdOverride = volts;
        state.dragIpcQueuedVolts = volts;
        this.flushDragThreshold(viewKey, state);
        this.target.redrawLast();
    }

    /**
     * Put the engine, state and chrome back at the threshold the drag started
     * from, after any drag request still in flight lands.
     */
    private cancelTriggerThreshold(viewKey: string): void {
        const state = this.views.viewStates.get(viewKey);
        if (!state) {
            return;
        }
        state.dragIpcQueuedVolts = null;
        const volts = state.dragStartThreshold;
        state.dragStartThreshold = null;
        if (volts === null) {
            state.triggerThresholdOverride = null;
            this.refreshScopesFromEngine();
            return;
        }
        state.triggerThreshold = volts;
        state.triggerThresholdOverride = volts;
        const bufferKeys = this.views.groupBufferKeys(viewKey);
        if (bufferKeys.length > 0) {
            const inFlight = state.dragIpc ?? Promise.resolve();
            this.runControlIpc(viewKey, state, () =>
                inFlight.then(() =>
                    electronAPI.synthesizer.setScopeTriggerThreshold(
                        bufferKeys,
                        volts,
                    ),
                ),
            );
        } else {
            state.triggerThresholdOverride = null;
        }
        this.target.redrawLast();
    }

    private commitTriggerThreshold(viewKey: string, volts: number): void {
        const state = this.views.viewStates.get(viewKey);
        if (!state) {
            return;
        }
        state.triggerThreshold = volts;
        state.triggerThresholdOverride = volts;
        state.dragIpcQueuedVolts = null;
        state.dragStartThreshold = null;
        const bufferKeys = this.views.groupBufferKeys(viewKey);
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
        this.target.redrawLast();
        const mode = state.triggerMode === 'single' ? 'single' : 'trig';
        this.views.writeConfig(viewKey, {
            trigger: triggerEditValue(mode, volts),
        });
    }

    private applyTriggerMode(
        viewKey: string,
        nextMode: 'roll' | 'trig' | 'single',
    ): void {
        const state = this.views.viewStates.get(viewKey);
        if (!state) {
            return;
        }
        state.triggerMode = nextMode;
        this.views.applyOptimisticMode(viewKey, optimisticActiveMode(nextMode));
        const bufferKeys = this.views.groupBufferKeys(viewKey);
        if (bufferKeys.length > 0) {
            this.runControlIpc(viewKey, state, () =>
                electronAPI.synthesizer.setScopeTriggerMode(
                    bufferKeys,
                    nextMode,
                ),
            );
        }
        this.views.writeConfig(viewKey, {
            trigger: triggerEditValue(nextMode, currentTriggerThreshold(state)),
        });
    }

    private toggleTriggerMode(viewKey: string): void {
        const state = this.views.viewStates.get(viewKey);
        if (!state) {
            return;
        }
        this.applyTriggerMode(
            viewKey,
            state.triggerMode === 'roll' ? 'trig' : 'roll',
        );
    }

    private toggleSingleMode(viewKey: string): void {
        const state = this.views.viewStates.get(viewKey);
        if (!state) {
            return;
        }
        this.applyTriggerMode(
            viewKey,
            state.triggerMode === 'single' ? 'trig' : 'single',
        );
    }

    private rearmSingle(viewKey: string): void {
        const state = this.views.viewStates.get(viewKey);
        if (!state) {
            return;
        }
        state.triggerMode = 'single';
        this.views.applyOptimisticMode(viewKey, 'arm');
        const bufferKeys = this.views.groupBufferKeys(viewKey);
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
        const state = this.views.viewStates.get(viewKey);
        if (!state) {
            return;
        }
        state.controlGen++;
        state.range = range;
        state.rangeSettled = true;
        state.groupBar?.setRange(range);
        for (const [, rec] of this.views.siblingPanes(viewKey)) {
            scopeChromeOf(rec.canvas)?.setRange(range);
        }
        this.target.redrawLast();
        if (writeToSource) {
            this.views.writeConfig(viewKey, { range });
        }
    }
    private selectTimebase(
        viewKey: string,
        timebase: ScopeTimebaseLiteral,
    ): void {
        const state = this.views.viewStates.get(viewKey);
        if (!state) {
            return;
        }
        state.controlGen++;
        state.timebaseOverride = timebase;
        state.groupBar?.setTimebase(timebase);
        for (const [, rec] of this.views.siblingPanes(viewKey)) {
            scopeChromeOf(rec.canvas)?.setTimebase(timebase);
        }
        const bufferKeys = this.views.groupBufferKeys(viewKey);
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
        this.views.writeConfig(viewKey, { timebase });
    }

    private applyTriggerSource(
        viewKey: string,
        laneKey: string | null,
        spec: string | null,
    ): void {
        const state = this.views.viewStates.get(viewKey);
        if (!state) {
            return;
        }
        state.triggerSource = laneKey;
        this.views.syncTriggerRoles(viewKey);

        const currentMode = state.triggerMode;
        const groupKeys = this.views.groupBufferKeys(viewKey);
        let masterKey: ScopeBufferKey | undefined;
        if (laneKey) {
            for (const [paneKey, rec] of this.views.siblingPanes(viewKey)) {
                if (rec.laneKeys.length === 1 && rec.laneKeys[0] === laneKey) {
                    masterKey = this.views.lastBufferKeys.get(paneKey)?.[0];
                    break;
                }
            }
        }
        const switchingFromRoll = Boolean(laneKey) && currentMode === 'roll';
        if (switchingFromRoll) {
            state.triggerMode = 'trig';
            this.views.applyOptimisticMode(viewKey, 'trig');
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
            patch.trigger = triggerEditValue(
                'trig',
                currentTriggerThreshold(state),
            );
        } else if (!laneKey && currentMode !== 'roll') {
            patch.trigger = triggerEditValue(
                currentMode,
                currentTriggerThreshold(state),
            );
        }
        this.views.writeConfig(viewKey, patch);
    }
}
