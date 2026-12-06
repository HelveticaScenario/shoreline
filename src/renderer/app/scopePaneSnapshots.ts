import type { ScopeActiveMode, ScopeBufferKey } from '@modular/core';
import { scopeChromeOf } from './scopeChrome';
import type { ScopeFrames } from './scopeFrames';
import type { ScopeViewRegistry } from './scopeViewRegistry';
import { aggregateActiveModes, mergeActiveMode } from './scopeViewState';

interface PaneSnapshot {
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
}

interface GroupAgg {
    min: number;
    max: number;
    allBounded: boolean;
    boundsLo: number;
    boundsHi: number;
    allGateOrTrig: boolean;
    activeMode: ScopeActiveMode;
    triggerLevel: number | null;
    dragging: boolean;
}

/**
 * Collect each pane's frame data and aggregate vertical bounds and mode per
 * view, recording each pane's buffer keys for control IPC.
 */
export function collectPaneSnapshots(
    views: ScopeViewRegistry,
    frames: ScopeFrames,
): { snapshots: PaneSnapshot[]; groupAggs: Map<string, GroupAgg> } {
    const snapshots: PaneSnapshot[] = [];
    const groupAggs = new Map<string, GroupAgg>();

    // Pass 1: collect each pane's frame data and aggregate vertical bounds & mode per view.
    for (const [scopeKey, rec] of views.panes.entries()) {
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
            if (stats.outputType !== 'gate' && stats.outputType !== 'trig') {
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

        views.lastBufferKeys.set(scopeKey, bufferKeys);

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

    return { groupAggs, snapshots };
}
