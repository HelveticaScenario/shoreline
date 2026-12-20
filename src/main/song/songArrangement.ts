import type { SongScript } from '@shoreline/lang';
import { cueLabel } from '../../shared/song/songCues';
import type { SongLine } from '../../shared/song/songLines';
import type { SongMidiBinding } from '../../shared/song/songMidi';
import type { SongCue } from '../../shared/song/songTypes';
import { DECIDE_GRACE, type SongToMainMessage } from '../../song/protocol';
import { refNames } from './composeCue';
import { LaunchPlacer, type PlayheadReading } from './songLaunches';
import type { SongTimeMap } from './songTimeMap';
import type { TimelineItem } from './songDue';
import { SongTimeline, type TimelineCue } from './songTimeline';

const refusalOf = ({
    line,
    message,
}: {
    message: string;
    line?: number;
}): { message: string; line?: number } => ({
    message,
    ...(line === undefined ? {} : { line }),
});

/** A message of a run that the arrangement follows. */
export type RunMessage = Exclude<
    SongToMainMessage,
    { type: 'pong' | 'started' }
>;

/** How the arrangement of one song run goes, as the song's state shows it. */
export type ArrangementStatus = 'playing' | 'ended' | 'error';

/**
 * One run of a song script as Main follows it: the cues its conductor run
 * emitted, in order, once the text of every scene or node each names is at
 * hand, so composing a cue never waits.
 */
export class Arrangement {
    readonly timeline: SongTimeline;
    status: ArrangementStatus = 'playing';
    error: { message: string; line?: number } | null = null;
    /** The `cue(`/`queue(` lines of the script the run plays (`songLines`). */
    lines: SongLine[] = [];
    /** The notes and controllers the run's handlers and loops listen to. */
    bindings: SongMidiBinding[] = [];
    /** Why each cue's or launch's run was refused. */
    readonly cueErrors = new Map<TimelineCue, string>();
    private readonly nodes = new Map<string, string | null>();
    private intake: Promise<void> = Promise.resolve();
    private nextIndex = 0;
    private readonly launches: LaunchPlacer;
    /** Where the run's conductor was told it stands last. */
    private sent: number;

    /**
     * A run of `script`; `fetch` reads the text of a scene or node.
     * `reloads`: the run of a song that plays this one reloads, whose map
     * of the song's bars to the arrangement's it takes a copy of, its
     * conductor standing where that one's stands.
     */
    constructor(
        readonly runId: number,
        readonly script: SongScript,
        private readonly fetch: (name: string) => Promise<string | null>,
        reloads?: Arrangement,
    ) {
        this.timeline = new SongTimeline(
            reloads !== undefined,
            reloads?.time.carry(),
        );
        this.launches = new LaunchPlacer(this.timeline);
        this.sent = reloads?.sent ?? -Infinity;
    }

    /** How the song's bars map to the arrangement's. */
    get time(): SongTimeMap {
        return this.timeline.plan.time;
    }

    /** Where the run's conductor stands at song bar `position` (`SongTimeMap.playhead`). */
    playhead(position: number): number {
        this.sent = this.time.playhead(position, this.sent);
        return this.sent;
    }

    /**
     * The arrangement bar a MIDI event at song bar `song` is stamped with:
     * where the map puts it, but never before the bars whose `loopUntil`
     * decisions the run's conductor has made, which a pending Step can
     * bring ahead of the arrangement. So a replay of the run's presses
     * decides every loop as it did.
     */
    stamp(song: number): number {
        return Math.max(this.time.arranged(song), this.sent - DECIDE_GRACE);
    }

    /** The text of scene or node `name`, or null when the history lacks it. */
    nodeText(name: string): string | null {
        return this.nodes.get(name) ?? null;
    }

    /**
     * Takes a message of this run, after every one before it; `now` gives
     * where the song stands, for a launch. Calls `changed` once the message
     * took effect.
     */
    take(
        msg: RunMessage,
        now: () => PlayheadReading,
        changed: () => void,
    ): void {
        this.intake = this.intake.then(async () => {
            switch (msg.type) {
                case 'cue':
                    await this.prefetch(refNames(msg.ref));
                    this.timeline.add(msg);
                    this.nextIndex = Math.max(this.nextIndex, msg.index + 1);
                    break;
                case 'launch': {
                    await this.prefetch(refNames(msg.ref));
                    const { bars, from, line, on, pressed, ref } = msg;
                    this.launches.add(
                        {
                            bars: bars ?? null,
                            index: this.nextIndex++,
                            line,
                            on,
                            ref,
                            ...(pressed === undefined
                                ? {
                                      moment: from,
                                      replayed: msg.replayed === true,
                                  }
                                : { pressed }),
                        },
                        now(),
                    );
                    break;
                }
                case 'ended':
                    if (this.status === 'playing') {
                        this.status = 'ended';
                    }
                    this.timeline.finish();
                    break;
                case 'listen':
                    this.bindings = msg.bindings;
                    break;
                case 'handlerError':
                    this.error = refusalOf(msg);
                    break;
                case 'handlersRecovered':
                    if (this.status !== 'error') {
                        this.error = null;
                    }
                    break;
                case 'error':
                    this.status = 'error';
                    this.error = refusalOf(msg);
                    this.timeline.finish();
                    break;
                case 'scope':
                    return;
            }
            changed();
        });
    }

    /**
     * The arrangement's clock changed from song bar `bar` on: the run's
     * launches and decisions from there are made again.
     */
    retime(bar: number, reading: PlayheadReading): void {
        this.launches.retime(bar, reading);
    }

    /**
     * The cue playing at song bar `position`, as the song's state shows it:
     * from its arrangement bar, or from its song bar for a launch.
     */
    cueAt(position: number): SongCue | null {
        return this.shown(this.timeline.current(position));
    }

    /** The item that plays next after song bar `position`, as `cueAt` shows it. */
    nextAt(position: number): SongCue | null {
        return this.shown(this.timeline.upcoming(position));
    }

    /**
     * The run reached the cue Run from Cursor plays to, which starts at
     * arrangement bar `at`: its arrangement begins there at song bar
     * `song`, standing still on that cue when `held`, and the launches it
     * made are placed again, those made before it never playing.
     */
    land(
        song: number,
        at: number,
        held: boolean,
        reading: PlayheadReading,
    ): void {
        this.time.restart(
            held
                ? { arranged: at, holds: 'at', rate: 0, song }
                : { arranged: at, rate: 1, song },
        );
        this.sent = -Infinity;
        this.launches.retime(-Infinity, reading);
    }

    private shown(item: TimelineItem | null): SongCue | null {
        if (!item) {
            return null;
        }
        const { cue, launch, start } = item;
        const error = this.cueErrors.get(cue);
        return {
            at: launch ? start : cue.at,
            bars: cue.bars,
            label: cueLabel(cue.ref),
            launch,
            line: cue.line,
            ...(error === undefined ? {} : { error }),
        };
    }

    /**
     * Reads again every scene and node read so far, so a scene tagged or
     * moved since plays; a read that fails keeps the text read before.
     * Resolves to the names whose text changed.
     */
    async refresh(): Promise<Set<string>> {
        const changed = new Set<string>();
        for (const [name, before] of [...this.nodes]) {
            try {
                const text = await this.fetch(name);
                if (text !== before) {
                    this.nodes.set(name, text);
                    changed.add(name);
                }
            } catch {
                continue;
            }
        }
        return changed;
    }

    /** Reads the text of each scene or node of `names` not read yet. */
    async prefetch(names: Iterable<string>): Promise<void> {
        for (const name of names) {
            if (!this.nodes.has(name)) {
                this.nodes.set(name, await this.fetch(name).catch(() => null));
            }
        }
    }
}
