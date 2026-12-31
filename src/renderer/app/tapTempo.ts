import { MAX_TEMPO } from '../../shared/sessionTypes';

/** How long after a tap the next still belongs to the same run of taps. */
export const TAP_GAP_MS = 2000;

/** How many of the last beats the tempo is the average of. */
const AVERAGED_BEATS = 8;

/** How far off the tempo so far, as a ratio, a beat starts a new one. */
const NEW_TEMPO_RATIO = 1.5;

/** Reads a tempo from taps on the beat. */
export class TapTempo {
    /** When each tap of the run came, oldest first. */
    private taps: number[] = [];

    /**
     * The whole BPM of the taps so far with one at `atMs`, or null for the
     * first of a run. A steady run averages its last beats, so one uneven tap
     * barely moves it, while a clearly faster or slower beat starts over.
     */
    tap(atMs: number): number | null {
        const last = this.taps.at(-1);
        if (last === undefined || atMs - last > TAP_GAP_MS || atMs <= last) {
            this.taps = [atMs];
            return null;
        }
        const beat = atMs - last;
        const average = this.averageBeat();
        if (
            average !== null &&
            Math.max(beat / average, average / beat) > NEW_TEMPO_RATIO
        ) {
            this.taps = [last];
        }
        this.taps = [...this.taps, atMs].slice(-(AVERAGED_BEATS + 1));
        return Math.min(MAX_TEMPO, Math.round(60_000 / this.averageBeat()!));
    }

    /** The average time between taps, or null before the second. */
    private averageBeat(): number | null {
        const beats = this.taps.length - 1;
        return beats < 1 ? null : (this.taps[beats] - this.taps[0]) / beats;
    }
}
