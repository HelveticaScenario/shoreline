import { engineBar, type BarReading } from '../../shared/song/songBars';
import type { SongCue, SongState } from '../../shared/song/songTypes';

type SongTime = SongState['time'];
type ProgressState = Pick<SongState, 'cue' | 'startBar' | 'time' | 'held'>;

type Breakpoint = NonNullable<SongTime>['now'];

/** The breakpoint in force at song bar `songBar`: before the first one, the first. */
const pointAt = (time: NonNullable<SongTime>, songBar: number): Breakpoint =>
    time.next !== null && songBar >= time.next.song ? time.next : time.now;

/**
 * The arrangement bar song bar `songBar` stands at under `time`; before the
 * first breakpoint it stands at that one's bar. Without a map the two
 * clocks agree.
 */
export function arrangedAt(time: SongTime, songBar: number): number {
    if (time === null) {
        return songBar;
    }
    const point = pointAt(time, songBar);
    return point.arranged + point.rate * Math.max(0, songBar - point.song);
}

/** How far into what plays the transport stands. */
export interface ItemProgress {
    /** The bar it plays, counted from 1, never past `bars`. */
    bar: number;
    /** Its length in whole bars; null for a launch without `bars`. */
    bars: number | null;
    /** Whether the arrangement stands still. */
    held: boolean;
    /** How far through the bar the transport is, from 0 to 1. */
    phase: number;
}

/**
 * How far into the cue or launch that plays the transport stands: a cue
 * counts arrangement bars, which stand still under a hold, and a launch
 * counts song bars. Null while nothing plays or before the song knows
 * where it started.
 */
export function itemProgress(
    { cue, held, startBar, time }: ProgressState,
    transport: BarReading | null,
): ItemProgress | null {
    if (!cue || startBar === null || !transport) {
        return null;
    }
    const songBar = engineBar(transport) - startBar;
    const clock = cue.launch ? songBar : arrangedAt(time, songBar);
    const into = Math.max(1, Math.floor(clock - cue.at) + 1);
    const bars = cue.bars === null ? null : Math.ceil(cue.bars);
    return {
        bar: bars === null ? into : Math.min(into, bars),
        bars,
        held: time === null ? held : pointAt(time, songBar).rate === 0,
        phase: songBar > 0 ? songBar - Math.floor(songBar) : 0,
    };
}

/** `bar 5 / 8`, `bar 5` for a launch without `bars`, `· held` after either while held. */
export function progressText({ bar, bars, held }: ItemProgress): string {
    const count = bars === null ? `bar ${bar}` : `bar ${bar} / ${bars}`;
    return held ? `${count} · held` : count;
}

/** `next · bar 9`: where the next item starts, in its own clock, counted from 1. */
export const nextText = (next: SongCue): string =>
    `next · bar ${Math.floor(next.at) + 1}`;

/**
 * What the song plays and how far into it, as the transport reads now:
 * `drop-a · bar 5 / 8`, `drop-a · bar 5 / 8 · held` while held, or just
 * the bar for a scene `queue` launched without `bars`.
 * Null while no cue plays.
 */
export function cueProgress(
    state: ProgressState,
    transport: BarReading | null,
): string | null {
    if (!state.cue) {
        return null;
    }
    const progress = itemProgress(state, transport);
    return progress === null
        ? state.cue.label
        : `${state.cue.label} · ${progressText(progress)}`;
}

/**
 * Whether the song stands still once what waits applies: held with no
 * Resume waiting, or a Hold or Step waiting. Hold and Resume toggle on it,
 * so a second press takes back the first before its bar.
 */
export const holding = ({ held, time }: Pick<SongState, 'held' | 'time'>) =>
    time?.next ? time.next.rate === 0 : held;
