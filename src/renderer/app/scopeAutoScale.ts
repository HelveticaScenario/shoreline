import type {
    ScopeConfigPatch,
    ScopeTimebaseLiteral,
    ScopeTriggerEditValue,
} from '@shoreline/lang';
import electronAPI from '../electronAPI';
import { computeAutoRange } from './scopeAutoRange';
import { scopeChromeOf } from './scopeChrome';
import { type ScopeDrawTarget, toScopeFrames } from './scopeFrames';
import type { ScopeViewRegistry } from './scopeViewRegistry';

/**
 * Fit `viewKey`'s timebase, trigger, and vertical range to the current
 * signal, then write what changed back to the patch.
 */
export function autoScaleView(
    views: ScopeViewRegistry,
    target: ScopeDrawTarget,
    viewKey: string,
): void {
    const state = views.viewStates.get(viewKey);
    if (!state) {
        return;
    }
    const bufferKeys = views.groupBufferKeys(viewKey);
    if (bufferKeys.length === 0) {
        return;
    }

    const gen = ++state.controlGen;
    state.pendingControlOps++;
    let released = false;
    const releasePending = () => {
        if (!released) {
            released = true;
            state.pendingControlOps = Math.max(0, state.pendingControlOps - 1);
        }
    };
    const isCurrent = () =>
        views.viewStates.get(viewKey) === state &&
        state.controlGen === gen &&
        views.siblingPanes(viewKey).length > 0;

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
                for (const [, rec] of views.siblingPanes(viewKey)) {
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
                          isGateOrTrig: fallbackInput?.isGateOrTrig ?? false,
                          max: rangeMax,
                          min: rangeMin,
                      }
                    : fallbackInput;
            const nextRange = rangeInput ? computeAutoRange(rangeInput) : null;
            if (nextRange) {
                state.range = nextRange;
                state.rangeSettled = true;
                state.groupBar?.setRange(nextRange);
                for (const [, rec] of views.siblingPanes(viewKey)) {
                    scopeChromeOf(rec.canvas)?.setRange(nextRange);
                }
            }

            releasePending();
            if (scopeData.length > 0) {
                target.draw(toScopeFrames(scopeData));
            } else {
                target.redrawLast();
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
                views.writeConfig(viewKey, patch);
            }
        })
        .catch(() => {})
        .finally(releasePending);
}
