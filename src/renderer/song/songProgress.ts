import { engineBar, type BarReading } from '../../shared/song/songBars';
import type { SongState } from '../../shared/song/songTypes';

/**
 * What the song plays and how far into it, as the transport reads now:
 * `drop-a · bar 5 / 8`, or just the bar for a scene `queue` launched
 * without `bars`.
 * Null while no cue plays.
 */
export function cueProgress(
    { cue, startBar }: Pick<SongState, 'cue' | 'startBar'>,
    transport: BarReading | null,
): string | null {
    if (!cue) {
        return null;
    }
    if (startBar === null || !transport) {
        return cue.label;
    }
    const into = Math.max(
        1,
        Math.floor(engineBar(transport) - startBar - cue.at) + 1,
    );
    if (cue.bars === null) {
        return `${cue.label} · bar ${into}`;
    }
    const total = Math.ceil(cue.bars);
    return `${cue.label} · bar ${Math.min(into, total)} / ${total}`;
}
