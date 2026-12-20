import type { CueRef } from '../../song/protocol';
import { nextBeat, nextWholeBar } from './songGrid';
import type { Launch } from './songPlan';
import { SAME_BAR } from './songTimeMap';
import type { SongTimeline } from './songTimeline';

/** Where the song's playhead stands, the beats per bar and the lead a cue needs. */
export interface PlayheadReading {
    position: number;
    beatsPerBar: number;
    lead: number;
}

/**
 * The bar or beat a launch `on` plays from: the first at or after song bar
 * `from` that is at least the lead past the playhead, unless `replayed` by
 * a reload catching up, which keeps it where the song had it.
 */
export function launchBar(
    on: 'nextBar' | 'nextBeat',
    from: number,
    { beatsPerBar, lead, position }: PlayheadReading,
    replayed = false,
): number {
    // A `from` a rounding error past its bar or beat stays on it.
    const reach = replayed ? -Infinity : position;
    return on === 'nextBar'
        ? Math.max(Math.ceil(from - SAME_BAR), nextWholeBar(reach, lead))
        : Math.max(
              Math.ceil(from * beatsPerBar - SAME_BAR) / beatsPerBar,
              nextBeat(reach, beatsPerBar, lead),
          );
}

/** A launch a run made, `index`th of its items, before it is placed in song time. */
export interface MadeLaunch {
    ref: CueRef;
    on: 'nextBar' | 'nextBeat';
    bars: number | null;
    line: number;
    index: number;
    /** A MIDI handler's: the song bar of its press. */
    pressed?: number;
    /** `arrange()`'s: the arrangement bar it was made for. */
    moment?: number;
    /** `arrange()` made it while the run caught up with the playhead. */
    replayed?: boolean;
}

/**
 * Places a run's launches in song time and plays them on its timeline: a
 * handler's from the song bar of its press, and one `arrange()` made from
 * where arrangement time reaches its moment, which waits while a hold keeps
 * arrangement time short of it. When the arrangement's clock changes from a
 * bar on, every launch `arrange()` made placed there or later is placed
 * again, so the run plays what a run made under the changed clock plays.
 */
export class LaunchPlacer {
    private waiting: MadeLaunch[] = [];

    constructor(private readonly timeline: SongTimeline) {}

    add(made: MadeLaunch, reading: PlayheadReading): void {
        this.waiting.push(made);
        this.place(reading);
    }

    /** The arrangement's clock changed from song bar `bar` on. */
    retime(bar: number, reading: PlayheadReading): void {
        for (const launch of this.timeline.plan.withdraw(bar)) {
            this.waiting.push(madeOf(launch));
        }
        this.place(reading);
        this.timeline.replan(bar);
    }

    private place(reading: PlayheadReading): void {
        const { timeline } = this;
        // A launch made for before the arrangement's map begins never plays.
        const { time } = timeline.plan;
        const start = time.landed ?? -Infinity;
        this.waiting = this.waiting.filter((made) => {
            if (made.moment !== undefined && made.moment < start - SAME_BAR) {
                return false;
            }
            const from = made.pressed ?? time.placed(made.moment ?? -Infinity);
            if (from === null) {
                return true;
            }
            timeline.launch({
                at: launchBar(
                    made.on,
                    from,
                    reading,
                    made.replayed === true && timeline.catchingUp,
                ),
                bars: made.bars,
                from,
                grid: made.on === 'nextBar' ? 1 : reading.beatsPerBar,
                index: made.index,
                line: made.line,
                ref: made.ref,
                ...(made.moment === undefined ? {} : { moment: made.moment }),
            });
            return false;
        });
    }
}

/** The launch `arrange()` made that `launch` placed, to place again. */
const madeOf = ({
    bars,
    grid,
    index,
    line,
    moment,
    ref,
}: Launch): MadeLaunch => ({
    bars,
    index,
    line,
    moment,
    on: grid === 1 ? 'nextBar' : 'nextBeat',
    ref,
});
