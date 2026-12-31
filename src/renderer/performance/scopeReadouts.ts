import type { PaneReading } from '../app/scopeReading';
import {
    ScopeChordStabilizer,
    ScopeSignalStabilizer,
    type SignalReadoutDisplay,
} from '../app/scopeSignalStabilizer';

/** A readout worked out once for each of the engine's frames, however often
 *  the view repaints it. */
class Readout<T> {
    private shown: { data: Float32Array | undefined; value: T } | null = null;

    constructor(
        private readonly update: (
            reading: PaneReading | null,
            nowMs: number,
        ) => T,
    ) {}

    read(reading: PaneReading | null): T {
        const data = reading?.lanes[0].data;
        if (this.shown === null || this.shown.data !== data) {
            const value = this.update(reading, performance.now());
            this.shown = { data, value };
        }
        return this.shown.value;
    }
}

function signalReadout(): Readout<SignalReadoutDisplay> {
    const signal = new ScopeSignalStabilizer();
    return new Readout((reading, nowMs) =>
        signal.update(
            {
                chordName:
                    reading && reading.lanes.length > 1
                        ? reading.chordName
                        : null,
                detectedHz: reading?.detectedHz ?? null,
            },
            nowMs,
        ),
    );
}

function chordReadout(): Readout<string | null> {
    const chord = new ScopeChordStabilizer();
    return new Readout((reading, nowMs) =>
        chord.update(reading?.chordName ?? null, nowMs),
    );
}

/** The readouts of one view's panes, held steady from frame to frame. */
export class ScopeReadouts {
    readonly chord = chordReadout();
    private readonly signals = new Map<string, Readout<SignalReadoutDisplay>>();

    signal(paneKey: string): Readout<SignalReadoutDisplay> {
        const signal = this.signals.get(paneKey) ?? signalReadout();
        this.signals.set(paneKey, signal);
        return signal;
    }
}
