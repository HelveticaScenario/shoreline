import type { ScopeActiveMode, ScopeBufferKey } from '@modular/core';
import type { ScopeTraceLane } from './oscilloscope';
import type { ScopeFrames } from './scopeFrames';
import { mergeActiveMode } from './scopeViewState';

/** What the engine's scope frames hold for the lanes a pane draws. */
export interface PaneReading {
    lanes: ScopeTraceLane[];
    bufferKeys: ScopeBufferKey[];
    min: number;
    max: number;
    msPerFrame: number;
    timebaseLabel: string | null;
    triggerLevel: number | null;
    mode: ScopeActiveMode;
    detectedHz: number | null;
    chordName: string | null;
    /** Whether every lane is a Gate or Trig output. */
    allGateOrTrig: boolean;
}

/** Read the lanes `laneKeys` name, or null when `frames` has none of them. */
export function readPane(
    laneKeys: readonly string[],
    frames: ScopeFrames,
): PaneReading | null {
    const lanes: ScopeTraceLane[] = [];
    const bufferKeys: ScopeBufferKey[] = [];
    const detectedHzs: number[] = [];
    let min = Infinity;
    let max = -Infinity;
    let msPerFrame = 0;
    let timebaseLabel: string | null = null;
    let triggerLevel: number | null = null;
    let mode: ScopeActiveMode = 'roll';
    let chordName: string | null = null;
    let allGateOrTrig = true;

    for (const laneKey of laneKeys) {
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
        mode = mergeActiveMode(mode, stats.activeMode ?? 'roll');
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
        return null;
    }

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

    return {
        allGateOrTrig,
        bufferKeys,
        chordName,
        detectedHz,
        lanes,
        max: Number.isFinite(max) ? max : 0,
        min: Number.isFinite(min) ? min : 0,
        mode,
        msPerFrame,
        timebaseLabel,
        triggerLevel,
    };
}
