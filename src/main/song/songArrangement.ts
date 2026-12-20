import type { SongScript } from '@shoreline/lang';
import { cueLabel } from '../../shared/song/songCues';
import type { SongMidiBinding } from '../../shared/song/songMidi';
import type { SongCue } from '../../shared/song/songTypes';
import type { SongToMainMessage } from '../../song/protocol';
import { refNames } from './composeCue';
import { SAME_BAR } from './songPlan';
import {
    nextBeat,
    nextWholeBar,
    SongTimeline,
    type TimelineCue,
} from './songTimeline';

/**
 * The bar or beat a launch `on` plays from: the first at or after song bar
 * `from` that is at least the lead past the playhead, unless `replayed` by
 * a reload catching up, which keeps it where the song had it.
 */
export function launchBar(
    on: 'nextBar' | 'nextBeat',
    from: number,
    { beatsPerBar, lead, position }: Standing,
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

/** Where the song stands: the playhead, the beats per bar and the lead a cue needs. */
export interface Standing {
    position: number;
    beatsPerBar: number;
    lead: number;
}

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
    /** The notes and controllers the run's handlers and loops listen to. */
    bindings: SongMidiBinding[] = [];
    /** Why each cue's or launch's run was refused. */
    readonly cueErrors = new Map<TimelineCue, string>();
    private readonly nodes = new Map<string, string | null>();
    private intake: Promise<void> = Promise.resolve();
    private nextIndex = 0;

    /**
     * A run of `script`; `reloading`: it reloads a song that plays; `fetch`
     * reads the text of a scene or node.
     */
    constructor(
        readonly runId: number,
        readonly script: SongScript,
        reloading: boolean,
        private readonly fetch: (name: string) => Promise<string | null>,
    ) {
        this.timeline = new SongTimeline(reloading);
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
    take(msg: RunMessage, now: () => Standing, changed: () => void): void {
        this.intake = this.intake.then(async () => {
            switch (msg.type) {
                case 'cue':
                    await this.prefetch(refNames(msg.ref));
                    this.timeline.add(msg);
                    this.nextIndex = Math.max(this.nextIndex, msg.index + 1);
                    break;
                case 'launch': {
                    await this.prefetch(refNames(msg.ref));
                    const { from, line, on, ref } = msg;
                    const standing = now();
                    this.timeline.launch({
                        at: launchBar(
                            on,
                            from,
                            standing,
                            msg.replayed === true && this.timeline.catchingUp,
                        ),
                        bars: msg.bars ?? null,
                        from,
                        grid: on === 'nextBar' ? 1 : standing.beatsPerBar,
                        index: this.nextIndex++,
                        line,
                        ref,
                    });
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

    /** The cue playing at song bar `position`, as the song's state shows it. */
    cueAt(position: number): SongCue | null {
        const current = this.timeline.current(position);
        if (!current) {
            return null;
        }
        const { cue, start } = current;
        const error = this.cueErrors.get(cue);
        return {
            at: start,
            bars: cue.bars,
            label: cueLabel(cue.ref),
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
