import type { ScopeActiveMode } from '@modular/core';
import type { ScopeTriggerMode } from '../../shared/dsl/scopeConstants';
import { drawOscilloscope } from './oscilloscope';
import type { ScopeFrames } from './scopeFrames';
import { type PaneReading, readPane } from './scopeReading';
import type { ScopeViewRegistry } from './scopeViewRegistry';
import {
    type PaneRecord,
    mergeActiveMode,
    shownActiveMode,
    shownTriggerLevel,
} from './scopeViewState';

interface PaneSnapshot {
    pane: PaneRecord;
    reading: PaneReading;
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
    const snapshots: PaneSnapshot[] = [];
    const groupAggs = new Map<string, GroupAgg>();

    // Pass 1: gather per-pane traces and aggregate group-level trigger/gate state.
    for (const pane of views.panes.values()) {
        const reading = readPane(pane.laneKeys, frames);
        if (!reading) {
            continue;
        }
        pane.lastBufferKeys = reading.bufferKeys;
        snapshots.push({ pane, reading });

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
        if (!reading.allGateOrTrig) {
            agg.allGateOrTrig = false;
        }
        agg.activeMode = mergeActiveMode(agg.activeMode, reading.mode);
        if (agg.triggerLevel === null && reading.triggerLevel !== null) {
            agg.triggerLevel = reading.triggerLevel;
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
    for (const { pane, reading } of snapshots) {
        const {
            chordName,
            detectedHz,
            lanes,
            max,
            min,
            msPerFrame,
            timebaseLabel,
        } = reading;
        const agg = groupAggs.get(pane.viewKey);
        const state = views.getState(pane.viewKey);
        const range = state?.range ?? [-5, 5];

        const triggerLevel = shownTriggerLevel(state, reading.triggerLevel);
        const activeMode = shownActiveMode(state, reading.mode);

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
            triggerLevel,
        });

        const groupBar = state?.groupBar ?? null;
        if (groupBar && !updatedGroupBars.has(pane.viewKey)) {
            updatedGroupBars.add(pane.viewKey);
            const groupMode = shownActiveMode(
                state,
                agg?.activeMode ?? reading.mode,
            );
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
            triggerLevel,
        };
        drawOscilloscope(lanes, pane.canvas, {
            range,
            triggerLevel,
        });
    }
}
