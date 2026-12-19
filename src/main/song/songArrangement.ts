import type { SongScript } from '@shoreline/lang';
import { cueLabel } from '../../shared/song/songCues';
import type { SongCue } from '../../shared/song/songTypes';
import type { SongToMainMessage } from '../../song/protocol';
import { refNames } from './composeCue';
import { nextBeat, nextWholeBar, SongTimeline } from './songTimeline';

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
    /** Why each cue's run was refused, by cue index. */
    readonly cueErrors = new Map<number, string>();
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
     * the playhead, the beats per bar and the lead a jump needs. Calls
     * `changed` once the message took effect.
     */
    take(
        msg: RunMessage,
        now: () => { position: number; beatsPerBar: number; lead: number },
        changed: () => void,
    ): void {
        this.intake = this.intake.then(async () => {
            switch (msg.type) {
                case 'cue':
                    await this.prefetch(refNames(msg.ref));
                    this.timeline.add(msg);
                    this.nextIndex = Math.max(this.nextIndex, msg.index + 1);
                    break;
                case 'jump': {
                    await this.prefetch(refNames(msg.ref));
                    const { beatsPerBar, lead, position } = now();
                    const at =
                        msg.on === 'nextBar'
                            ? Math.max(
                                  Math.ceil(msg.from),
                                  nextWholeBar(position, lead),
                              )
                            : Math.max(
                                  Math.ceil(msg.from * beatsPerBar) /
                                      beatsPerBar,
                                  nextBeat(position, beatsPerBar, lead),
                              );
                    const { line, ref } = msg;
                    this.timeline.jump({
                        at,
                        bars: null,
                        index: this.nextIndex++,
                        line,
                        ref,
                    });
                    this.status = 'ended';
                    break;
                }
                case 'ended':
                    if (this.status === 'playing') {
                        this.status = 'ended';
                    }
                    break;
                case 'error':
                    this.status = 'error';
                    this.error = {
                        message: msg.message,
                        ...(msg.line === undefined ? {} : { line: msg.line }),
                    };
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
        const error = this.cueErrors.get(cue.index);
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
