import { diffEdits, type FacetParamResolver } from '@shoreline/lang';
import { commit, type State, textOf } from './changes';
import { canGoOn, type Made, type Written } from './backlog';
import { followedOn } from './following';
import type { Now } from './goingBack';
import { lineMove } from './movedLines';
import { playAs, withMoves } from './moving';
import { compose } from './needs';
import { remembered } from './recalling';
import { type Logged, LOGGED, reversedIn } from './reversing';
import type { Tracked } from './items';
import { Replays } from './replays';

/** The buffer as it was when someone asked for an update, until it lands. */
export class Moment {
    constructor(
        public state: Tracked,
        /** How many edits of the backlog were made before it. */
        public at: number,
    ) {}
}

/** The buffer as it was before an update that may yet be cancelled. */
interface Kept extends Pick<Moment, 'at' | 'state'> {
    /** The moments open then, as they were. */
    readonly open: ReadonlyMap<Moment, Pick<Moment, 'at' | 'state'>>;
}

/** `state` with all of the text playing. */
const whole = (state: State): Tracked => ({
    changes: [],
    followed: [],
    playing: textOf(state),
    taken: [],
});

/** A buffer over time: what plays of it, and whose the rest is. */
export class Timeline {
    private readonly open = new Set<Moment>();
    private kept: Kept | null = null;
    /** What was written since the first moment that is open, or was kept. */
    private backlog: Made[] = [];
    /** The latest edits, each as it was made. */
    private log: readonly Logged[] = [];
    private steps: Now['steps'] = [];
    private past: Now['past'] = [];
    private readonly replays: Replays;
    state: Tracked;

    constructor(
        state: State,
        private readonly paramResolver: () => FacetParamResolver | undefined,
    ) {
        this.replays = new Replays(paramResolver);
        this.state = { ...state, followed: [] };
    }

    get hasOpen(): boolean {
        return this.open.size > 0;
    }

    get isKept(): boolean {
        return this.kept !== null;
    }

    /** Whether the edits made now may be made again. */
    private get isLogging(): boolean {
        return this.hasOpen || this.isKept;
    }

    write(written: Written): void {
        const { end, start } = written;
        const gone = textOf(this.state).slice(start, end);
        const isTyped = canGoOn(written);
        const plain = { ...written, gone };
        if (isTyped && gone === written.text) {
            return;
        }
        const { log, state: before } = this;
        const made = { ...plain, reversed: reversedIn(log, before, plain) };
        this.become(this.replays.next(this.now, made));
        this.log = [...log, { before, made: plain }].slice(-LOGGED);
        if (this.isLogging) {
            this.backlog.push(made);
        }
    }

    /**
     * Makes `edits` by one performer in turn, and returns them as they are told:
     * lines that they move past someone else's edit leave that theirs.
     */
    writeAll(edits: readonly Written[]): readonly Written[] {
        const moved = lineMove(this.now, edits, (...each) =>
            this.replays.next(...each),
        );
        if (!moved) {
            edits.forEach((each) => this.write(each));
            return edits;
        }
        this.become(moved.now);
        this.log = [];
        if (this.isLogging) {
            this.backlog.push(...moved.edits);
        }
        return moved.edits;
    }

    /** Remembers the buffer as it is, until `close`. */
    mark(): Moment {
        const moment = new Moment(this.state, this.backlog.length);
        this.open.add(moment);
        return moment;
    }

    close(moment: Moment): void {
        this.open.delete(moment);
        this.trim();
    }

    private trim(): void {
        if (!this.isLogging) {
            this.backlog = [];
        }
    }

    /** Remembers the buffer as it is, for `putBack`, until `letGo`. */
    keep(): void {
        this.kept = {
            at: this.backlog.length,
            open: new Map(
                [...this.open].map((moment) => [
                    moment,
                    { at: moment.at, state: moment.state },
                ]),
            ),
            state: this.state,
        };
    }

    letGo(): void {
        this.kept = null;
        this.trim();
    }

    /**
     * Undoes what landed or stopped since `keep`, and leaves what was written
     * since. `playing` is what plays again, with the controls that moved
     * since, or null when none of the buffer does.
     */
    putBack(playing: string | null): void {
        const { backlog, kept } = this;
        if (!kept) {
            return;
        }
        const { at, state } = kept;
        const was = state.playing;
        const moved = (each: Tracked): Tracked =>
            playing === null || playing === was || each.playing !== was
                ? each
                : followedOn(
                      each,
                      playAs(each, playing, this.paramResolver()),
                      diffEdits(was, playing),
                  );
        const base = moved(state);
        for (const moment of this.open) {
            const before = kept.open.get(moment);
            if (before) {
                moment.state = moved(before.state);
                moment.at = before.at;
            } else {
                const since = backlog.slice(at, moment.at);
                moment.state = this.replays.again(
                    base,
                    since,
                    moment.state,
                ).state;
            }
        }
        this.become(this.replays.again(base, backlog.slice(at), this.state));
        this.log = [];
        this.letGo();
    }

    /** Takes `playing` as what plays, after a control moved. */
    playingIs(playing: string): void {
        const was = this.state.playing;
        if (playing === was) {
            return;
        }
        // An update asked for before a format has the control in what it lands as.
        this.setAll((state) =>
            state.playing === was
                ? followedOn(
                      state,
                      playAs(state, playing, this.paramResolver()),
                      diffEdits(was, playing),
                  )
                : state,
        );
    }

    /**
     * None of the buffer plays any more, so an update of it is all that was in
     * it when it was asked for.
     */
    stop(): void {
        this.setAll(whole);
    }

    private setAll(change: (state: Tracked) => Tracked): void {
        this.become({ past: [], state: change(this.state), steps: [] });
        for (const moment of this.open) {
            moment.state = change(moment.state);
        }
    }

    /**
     * The update that `author` asked for at `moment` plays, as `playing` once
     * the controls that moved since are in it.
     */
    land(
        moment: Moment,
        author: string,
        withNeeds: boolean,
        playing: string,
    ): void {
        const { asked, commas, plays } = compose(moment.state, author);
        const isSame = [this, moment].every(
            ({ state }) => state.playing === playing,
        );
        if (plays.size === 0 && isSame) {
            this.close(moment);
            return;
        }
        const isWhole = withNeeds || asked.size === 0;
        const picked = moment.state.changes.filter(
            (change) => plays.has(change) && (isWhole || !asked.has(change)),
        );
        const landed = followedOn(
            moment.state,
            commit(moment.state, (change) => picked.includes(change)),
            picked.map(({ from, text, to }) => ({
                end: to,
                start: from,
                text,
            })),
        );
        // The commas that it was sent with, and then the controls that moved.
        const resolver = this.paramResolver();
        const sent = isWhole ? withMoves(landed, commas, resolver) : landed;
        const base = followedOn(
            landed,
            playAs(sent, playing, resolver),
            diffEdits(landed.playing, playing),
        );
        const { at } = moment;
        const { backlog } = this;
        this.close(moment);
        for (const other of this.open) {
            const since = backlog.slice(at, other.at);
            other.state = this.replays.again(base, since, other.state).state;
            other.at = Math.max(at, other.at);
        }
        this.become(this.replays.again(base, backlog.slice(at), this.state));
    }

    private get now(): Now {
        const { past, state, steps } = this;
        const { followed } = state;
        return { past, state: { ...remembered(state), followed }, steps };
    }

    private become({ past, state, steps }: Now): void {
        this.past = past;
        this.state = state;
        this.steps = steps;
    }
}
