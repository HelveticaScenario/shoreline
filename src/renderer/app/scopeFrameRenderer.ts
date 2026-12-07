import type { ScopeActiveMode, ScopeBufferKey } from '@modular/core';
import type { ScopeTriggerMode } from '../../shared/dsl/scopeConstants';
import {
    type ScopeTraceLane,
    drawOscilloscope,
    readScopeColors,
} from './oscilloscope';
import type { ScopeFrames } from './scopeFrames';
import type { ScopeViewRegistry } from './scopeViewRegistry';
import {
    type PaneRecord,
    mergeActiveMode,
    optimisticActiveMode,
} from './scopeViewState';

interface PaneSnapshot {
    pane: PaneRecord;
    lanes: ScopeTraceLane[];
    min: number;
    max: number;
    msPerFrame: number;
    timebaseLabel: string | null;
    triggerLevel: number | null;
    paneMode: ScopeActiveMode;
    detectedHz: number | null;
    chordName: string | null;
}

interface GroupAgg {
    allGateOrTrig: boolean;
    activeMode: ScopeActiveMode;
    triggerLevel: number | null;
    dragging: boolean;
}

/** Draw every registered oscilloscope pane and its chrome from one engine poll. */
export function drawScopeFrames(
    views: ScopeViewRegistry,
    frames: ScopeFrames,
): void {
    const colors = readScopeColors();
    const snapshots: PaneSnapshot[] = [];
    const groupAggs = new Map<string, GroupAgg>();

    // Pass 1: gather per-pane traces and aggregate group-level trigger/gate state.
    for (const pane of views.panes.values()) {
        const lanes: ScopeTraceLane[] = [];
        const bufferKeys: ScopeBufferKey[] = [];
        const detectedHzs: number[] = [];
        let min = Infinity;
        let max = -Infinity;
        let msPerFrame = 0;
        let timebaseLabel: string | null = null;
        let triggerLevel: number | null = null;
        let paneMode: ScopeActiveMode = 'roll';
        let chordName: string | null = null;
        let allGateOrTrig = true;

        for (const laneKey of pane.laneKeys) {
            const entry = frames.get(laneKey);
            if (!entry) {
                continue;
            }
            const { data, key, stats } = entry;
            lanes.push({ data, stats });
            bufferKeys.push(key);
            if (stats.min < min) {
                min = stats.min;
            }
            if (stats.max > max) {
                max = stats.max;
            }
            if (stats.msPerFrame > msPerFrame) {
                msPerFrame = stats.msPerFrame;
            }
            if (stats.timebaseLabel && timebaseLabel === null) {
                timebaseLabel = stats.timebaseLabel;
            }
            if (
                stats.triggerLevel !== undefined &&
                stats.triggerLevel !== null &&
                triggerLevel === null
            ) {
                triggerLevel = stats.triggerLevel;
            }
            paneMode = mergeActiveMode(paneMode, stats.activeMode ?? 'roll');
            if (
                stats.detectedHz !== undefined &&
                stats.detectedHz !== null &&
                Number.isFinite(stats.detectedHz) &&
                stats.detectedHz > 0
            ) {
                detectedHzs.push(stats.detectedHz);
            }
            if (stats.chordName && chordName === null) {
                chordName = stats.chordName;
            }
            if (stats.outputType !== 'gate' && stats.outputType !== 'trig') {
                allGateOrTrig = false;
            }
        }

        if (lanes.length === 0) {
            continue;
        }
        pane.lastBufferKeys = bufferKeys;

        // Show detected pitch when single-lane or when all overlaid lanes agree
        // within 2% (stereo / unison), avoiding a misleading single note on chords.
        const refHz = detectedHzs[0];
        const detectedHz =
            detectedHzs.length > 0 &&
            detectedHzs.every(
                (hz) => Math.abs(hz - refHz) / Math.max(refHz, 1e-6) < 0.02,
            )
                ? refHz
                : null;

        snapshots.push({
            chordName,
            detectedHz,
            lanes,
            max: Number.isFinite(max) ? max : 0,
            min: Number.isFinite(min) ? min : 0,
            msPerFrame,
            pane,
            paneMode,
            timebaseLabel,
            triggerLevel,
        });

        let agg = groupAggs.get(pane.viewKey);
        if (!agg) {
            agg = {
                activeMode: 'roll',
                allGateOrTrig: true,
                dragging: false,
                triggerLevel: null,
            };
            groupAggs.set(pane.viewKey, agg);
        }
        if (!allGateOrTrig) {
            agg.allGateOrTrig = false;
        }
        agg.activeMode = mergeActiveMode(agg.activeMode, paneMode);
        if (agg.triggerLevel === null && triggerLevel !== null) {
            agg.triggerLevel = triggerLevel;
        }
        if (pane.chrome.isDraggingTrigger()) {
            agg.dragging = true;
        }
    }

    // Settle steady vertical range & sync authoritative engine trigger state per view.
    for (const [viewKey, agg] of groupAggs.entries()) {
        const state = views.getState(viewKey);
        if (!state) {
            continue;
        }
        if (state.pendingControlOps === 0) {
            const observedMode: ScopeTriggerMode =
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

        // An unset range follows whether the scope shows only gates and
        // triggers, also when the lanes behind a reused id change kind.
        const autoRange = agg.allGateOrTrig ? 'gate' : 'signal';
        if (
            !state.rangeSettled ||
            (state.autoRange !== null && state.autoRange !== autoRange)
        ) {
            views.settleDefaultRange(viewKey, autoRange);
        }
    }

    // Pass 2: draw every canvas with its view's shared range and per-pane stats.
    const updatedGroupBars = new Set<string>();
    for (const snap of snapshots) {
        const {
            chordName,
            detectedHz,
            lanes,
            max,
            min,
            msPerFrame,
            pane,
            paneMode,
            timebaseLabel,
            triggerLevel,
        } = snap;
        const agg = groupAggs.get(pane.viewKey);
        const state = views.getState(pane.viewKey);
        const range = state?.range ?? [-5, 5];

        const overrideTrig = state?.triggerThresholdOverride ?? null;
        const effectiveTriggerLevel =
            triggerLevel !== null && overrideTrig !== null
                ? overrideTrig
                : triggerLevel;

        const suppressModeSync = (state?.pendingControlOps ?? 0) > 0;
        const activeMode = suppressModeSync
            ? optimisticActiveMode(state!.triggerMode)
            : paneMode;

        pane.chrome.update({
            activeMode,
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

        const groupBar = state?.groupBar ?? null;
        if (groupBar && !updatedGroupBars.has(pane.viewKey)) {
            updatedGroupBars.add(pane.viewKey);
            const groupMode = suppressModeSync
                ? optimisticActiveMode(state!.triggerMode)
                : (agg?.activeMode ?? activeMode);
            const justFrozeGroupSingle =
                state!.lastGroupActiveMode !== 'single' &&
                groupMode === 'single';
            state!.lastGroupActiveMode = groupMode;
            groupBar.syncTimebaseFromStats(msPerFrame, timebaseLabel);
            groupBar.setChordName(chordName, justFrozeGroupSingle);
            groupBar.setActiveMode(groupMode);
        }

        pane.lastDraw = {
            lanes,
            range,
            triggerLevel: effectiveTriggerLevel,
        };
        drawOscilloscope(lanes, pane.canvas, {
            colors,
            range,
            triggerLevel: effectiveTriggerLevel,
        });
    }
}
