import type { ScopeBufferKey } from '@modular/core';
import type { ScopeConfigPatch } from '@shoreline/lang';
import {
    type ScopeTimebase,
    type ScopeTriggerMode,
    type ScopeTriggerSource,
    normalizeScopeTimebase,
} from '../../shared/dsl/scopeConstants';
import electronAPI from '../electronAPI';
import type { ScopeChrome } from './scopeChrome';
import type { ScopeControlHandlers } from './scopeChromeDom';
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

    /** Build the shared handler table for `viewKey` and bind pane chrome + optional group bar. */
    bind(
        viewKey: string,
        chrome: ScopeChrome,
        groupBar?: ScopeGroupBar | null,
    ): ScopeControlHandlers {
        const handlers: ScopeControlHandlers = {
            onAutoScale: () => this.autoScale(viewKey),
            onCancelTriggerThreshold: () =>
                this.cancelTriggerThreshold(viewKey),
            onCommitTriggerThreshold: (volts) =>
                this.commitTriggerThreshold(viewKey, volts),
            onDragTriggerThreshold: (volts) =>
                this.setTriggerThreshold(viewKey, volts),
            onRearmSingle: () => this.rearmSingle(viewKey),
            onSelectRange: (range) => this.selectRange(viewKey, range),
            onSelectTimebase: (tb) => this.selectTimebase(viewKey, tb),
            onSelectTriggerSource: (laneKey, spec) =>
                this.applyTriggerSource(viewKey, laneKey, spec),
            onToggleSingleMode: () => this.toggleSingleMode(viewKey),
            onToggleTriggerMode: () => this.toggleTriggerMode(viewKey),
        };
        chrome.bind(handlers);
        groupBar?.bind(handlers);
        return handlers;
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
     * Run a scope control IPC while suppressing stale in-flight poll frames
     * from clobbering optimistic UI state, then pull one authoritative
     * post-mutation frame (which also keeps paused scopes live).
     */
    private runControlIpc<T>(
        viewKey: string,
        state: ScopeViewState,
        op: () => Promise<T>,
        onResult?: (result: T) => void,
    ): void {
        const gen = ++state.controlGen;
        state.pendingControlOps++;
        const isCurrent = () =>
            this.views.getState(viewKey) === state &&
            state.controlGen === gen &&
            this.views.hasMountedPanes(viewKey);
        let released = false;
        const release = () => {
            if (released) {
                return;
            }
            released = true;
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
            .then(async (result) => {
                if (!isCurrent()) {
                    return;
                }
                const scopeData = await electronAPI.synthesizer.getScopes();
                if (!isCurrent()) {
                    return;
                }
                onResult?.(result);
                release();
                if (scopeData.length > 0) {
                    this.target.draw(toScopeFrames(scopeData));
                } else if (onResult) {
                    this.target.redrawLast();
                }
            })
            .catch(() => {})
            .finally(release);
    }

    private autoScale(viewKey: string): void {
        const state = this.views.getState(viewKey);
        if (!state) {
            return;
        }
        const bufferKeys = this.views.groupBufferKeys(viewKey);
        if (bufferKeys.length === 0) {
            return;
        }

        this.runControlIpc(
            viewKey,
            state,
            () => electronAPI.synthesizer.autoScaleScope(bufferKeys),
            (result) => {
                const patch: ScopeConfigPatch = {};
                const rawTimebase =
                    result.division === 'beat' || result.division === 'bar'
                        ? result.division
                        : result.ms;
                const timebase = normalizeScopeTimebase(rawTimebase);
                if (timebase !== null) {
                    this.views.setViewTimebase(viewKey, timebase);
                    patch.timebase = timebase;
                }

                if (result.triggerMode === 'trig') {
                    const thresh =
                        result.triggerThreshold !== undefined &&
                        Number.isFinite(result.triggerThreshold)
                            ? result.triggerThreshold
                            : 0;
                    state.triggerMode = 'trig';
                    state.triggerThreshold = thresh;
                    state.triggerThresholdOverride = null;
                    patch.trigger = triggerEditValue('trig', thresh);
                } else if (result.triggerMode === 'roll') {
                    state.triggerMode = 'roll';
                    state.triggerThresholdOverride = null;
                    patch.trigger = false;
                }

                if (
                    result.rangeMin !== undefined &&
                    result.rangeMax !== undefined &&
                    Number.isFinite(result.rangeMin) &&
                    Number.isFinite(result.rangeMax) &&
                    result.rangeMax > result.rangeMin
                ) {
                    const nextRange: [number, number] = [
                        result.rangeMin,
                        result.rangeMax,
                    ];
                    state.autoRange = null;
                    this.views.setViewRange(viewKey, nextRange);
                    patch.range = nextRange;
                }

                if (
                    patch.timebase !== undefined ||
                    patch.range !== undefined ||
                    patch.trigger !== undefined
                ) {
                    this.views.writeConfig(viewKey, patch);
                }
            },
        );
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
            .updateScope(bufferKeys, { triggerThreshold: volts })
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
        const state = this.views.getState(viewKey);
        if (!state) {
            return;
        }
        if (state.dragStartThreshold === null) {
            // A drag supersedes every control still in flight, such as Auto.
            state.controlGen++;
            state.dragStartThreshold = state.triggerThreshold;
        }
        state.triggerThreshold = volts;
        state.triggerThresholdOverride = volts;
        state.dragIpcQueuedVolts = volts;
        this.flushDragThreshold(viewKey, state);
        this.target.redrawLast();
    }

    private settleTriggerThreshold(
        viewKey: string,
        state: ScopeViewState,
        volts: number,
    ): void {
        state.triggerThreshold = volts;
        state.triggerThresholdOverride = volts;
        const bufferKeys = this.views.groupBufferKeys(viewKey);
        if (bufferKeys.length > 0) {
            const inFlight = state.dragIpc ?? Promise.resolve();
            this.runControlIpc(viewKey, state, () => {
                // A control issued while the drag request lands wins.
                const gen = state.controlGen;
                return inFlight.then(() =>
                    state.controlGen === gen
                        ? electronAPI.synthesizer.updateScope(bufferKeys, {
                              triggerThreshold: volts,
                          })
                        : undefined,
                );
            });
        } else {
            state.triggerThresholdOverride = null;
        }
        this.target.redrawLast();
    }

    /**
     * Put the engine, state and chrome back at the threshold the drag started
     * from, after any drag request still in flight lands.
     */
    private cancelTriggerThreshold(viewKey: string): void {
        const state = this.views.getState(viewKey);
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
        this.settleTriggerThreshold(viewKey, state, volts);
    }

    private commitTriggerThreshold(viewKey: string, volts: number): void {
        const state = this.views.getState(viewKey);
        if (!state) {
            return;
        }
        state.dragIpcQueuedVolts = null;
        state.dragStartThreshold = null;
        this.settleTriggerThreshold(viewKey, state, volts);
        const mode = state.triggerMode === 'single' ? 'single' : 'trig';
        this.views.writeConfig(viewKey, {
            trigger: triggerEditValue(mode, volts),
        });
    }

    private applyTriggerMode(
        viewKey: string,
        state: ScopeViewState,
        nextMode: ScopeTriggerMode,
    ): void {
        state.triggerMode = nextMode;
        this.views.applyOptimisticMode(viewKey, optimisticActiveMode(nextMode));
        const bufferKeys = this.views.groupBufferKeys(viewKey);
        if (bufferKeys.length > 0) {
            this.runControlIpc(viewKey, state, () =>
                electronAPI.synthesizer.updateScope(bufferKeys, {
                    triggerMode: nextMode,
                }),
            );
        }
        this.views.writeConfig(viewKey, {
            trigger: triggerEditValue(nextMode, currentTriggerThreshold(state)),
        });
    }

    private toggleTriggerMode(viewKey: string): void {
        const state = this.views.getState(viewKey);
        if (state) {
            this.applyTriggerMode(
                viewKey,
                state,
                state.triggerMode === 'roll' ? 'trig' : 'roll',
            );
        }
    }

    private toggleSingleMode(viewKey: string): void {
        const state = this.views.getState(viewKey);
        if (state) {
            this.applyTriggerMode(
                viewKey,
                state,
                state.triggerMode === 'single' ? 'trig' : 'single',
            );
        }
    }

    private rearmSingle(viewKey: string): void {
        const state = this.views.getState(viewKey);
        if (!state) {
            return;
        }
        state.triggerMode = 'single';
        this.views.applyOptimisticMode(viewKey, 'arm');
        const bufferKeys = this.views.groupBufferKeys(viewKey);
        if (bufferKeys.length > 0) {
            this.runControlIpc(viewKey, state, () =>
                electronAPI.synthesizer.updateScope(bufferKeys, {
                    triggerMode: 'arm',
                }),
            );
        }
    }

    private selectRange(viewKey: string, range: [number, number]): void {
        const state = this.views.getState(viewKey);
        if (!state) {
            return;
        }
        state.controlGen++;
        state.autoRange = null;
        this.views.setViewRange(viewKey, range);
        this.target.redrawLast();
        this.views.writeConfig(viewKey, { range });
    }

    private selectTimebase(viewKey: string, timebase: ScopeTimebase): void {
        const state = this.views.getState(viewKey);
        if (!state) {
            return;
        }
        state.controlGen++;
        this.views.setViewTimebase(viewKey, timebase);
        const bufferKeys = this.views.groupBufferKeys(viewKey);
        if (bufferKeys.length > 0) {
            void electronAPI.synthesizer
                .updateScope(bufferKeys, { timebase })
                .then(() => this.refreshScopesFromEngine())
                .catch(() => {});
        }
        this.views.writeConfig(viewKey, { timebase });
    }

    private applyTriggerSource(
        viewKey: string,
        laneKey: string | null,
        spec: ScopeTriggerSource | null,
    ): void {
        const state = this.views.getState(viewKey);
        if (!state) {
            return;
        }
        state.triggerSource = laneKey;
        this.views.syncTriggerRoles(viewKey);

        const currentMode = state.triggerMode;
        const groupKeys = this.views.groupBufferKeys(viewKey);
        let masterKey: ScopeBufferKey | null = null;
        if (laneKey) {
            for (const rec of this.views.panesOf(viewKey)) {
                if (rec.laneKeys.length === 1 && rec.laneKeys[0] === laneKey) {
                    masterKey = rec.lastBufferKeys[0] ?? null;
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
            this.runControlIpc(viewKey, state, () =>
                electronAPI.synthesizer.updateScope(groupKeys, {
                    ...(switchingFromRoll ? { triggerMode: 'trig' } : {}),
                    triggerSource: masterKey,
                }),
            );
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
