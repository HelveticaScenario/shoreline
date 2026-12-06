import { drawOscilloscope, readScopeColors } from './oscilloscope';
import { scopeChromeOf } from './scopeChrome';
import type { ScopeFrames } from './scopeFrames';
import { collectPaneSnapshots } from './scopePaneSnapshots';
import type { ScopeViewRegistry } from './scopeViewRegistry';
import { aggregateActiveModes, optimisticActiveMode } from './scopeViewState';

/** Draw every registered oscilloscope pane and its chrome from one engine poll. */
export function drawScopeFrames(
    views: ScopeViewRegistry,
    frames: ScopeFrames,
): void {
    const colors = readScopeColors();
    const { groupAggs, snapshots } = collectPaneSnapshots(views, frames);

    // Settle steady vertical range & sync authoritative engine trigger state per view.
    for (const [viewKey, agg] of groupAggs.entries()) {
        const state = views.viewStates.get(viewKey);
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
                    : agg.activeMode === 'arm' || agg.activeMode === 'single'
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
                for (const [, rec] of views.siblingPanes(viewKey)) {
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
        const state = views.viewStates.get(viewKey);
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
        views.lastDrawn.set(snap.scopeKey, drawNow);
        drawNow();
    }
}
