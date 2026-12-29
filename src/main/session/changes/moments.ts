import { diffEdits, type FacetParamResolver } from '@shoreline/lang';
import { commit, has, type State, textOf } from './changes';
import { asPlayed } from './asPlayed';
import {
    canGoOn,
    goneOn,
    isTakenBack,
    type Made,
    onlyNew,
    together,
    type Written,
} from './backlog';
import { clearOf } from './clearing';
import { followedOn } from './following';
import { formatIn } from './formatting';
import {
    goneBack,
    type Now,
    pastWith,
    type Replayed,
    STEPS,
} from './goingBack';
import {
    addedIn,
    editIn,
    followedTo,
    type GoneOn,
    isOthers,
    leftBy,
    toldIn,
} from './goingOn';
import type { Tracked } from './items';
import { mergedIn } from './merging';
import { withLoneBraces } from './loneBraces';
import { withOriginals } from './originals';
import { lineMove } from './movedLines';
import { playAs, withMoves } from './moving';
import { compose } from './needs';
import { stillGone, wholeOptions } from './optionMoves';
import { remembered } from './recalling';
import { restored } from './restoring';
import { type Logged, LOGGED, reversedIn } from './reversing';
import { settleBeside } from './settle';
import { controlEditIn, isLayoutIn } from './controlEditing';
import { heardIn, unremembered } from './hearing';
import { typeIn } from './typing';
import { undoIn } from './undoing';
import { putBack, untouched } from './untouched';
import { unmoved } from './unmoving';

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

const WAYS = {
    control: heardIn,
    // What it changes besides the layout takes no one's code either.
    format: controlEditIn,
    redo: undoIn,
    typing: typeIn,
    undo: undoIn,
};

/** How many edits beside it are made again when one goes on. */
const AGAIN = 24;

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
    state: Tracked;

    constructor(
        state: State,
        private readonly paramResolver: () => FacetParamResolver | undefined,
    ) {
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
        this.become(this.next(this.now, made));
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
            this.next(...each),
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
                moment.state = this.again(base, since, moment.state).state;
            }
        }
        this.become(this.again(base, backlog.slice(at), this.state));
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
            other.state = this.again(base, since, other.state).state;
            other.at = Math.max(at, other.at);
        }
        this.become(this.again(base, backlog.slice(at), this.state));
    }

    /**
     * `edits` made to `base`, which left the text of `was` when they were made:
     * as few edits as leave that text too.
     */
    private again(base: Tracked, edits: readonly Made[], was: State): Now {
        const few = this.replay(base, together(edits));
        return textOf(few.state) === textOf(was)
            ? few
            : this.replay(base, edits);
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

    /** `edits` made to `base`. */
    private replay(base: Tracked, edits: readonly Made[]): Now {
        const { followed } = base;
        return edits.reduce<Now>((now, made) => this.next(now, made), {
            past: [],
            state: { ...remembered(base), followed },
            steps: [],
        });
    }

    /** What `made` leaves. */
    private next(now: Now, made: Made): Now {
        const next = this.left(now, made);
        if (made.kind !== 'undo') {
            return next;
        }
        const { followed } = next.state;
        const told = withOriginals(now.state, next.state, made);
        return { ...next, state: { ...told, followed } };
    }

    /** What `made` leaves, but for what others had of what it undoes. */
    private left(now: Now, made: Made): Now {
        const { author } = made;
        const { state } = now;
        const past = now.past.filter((each) => each.author === author);
        const back = canGoOn(made) ? goneBack(state, made, past) : null;
        if (back) {
            return { ...back, past: pastWith(past, now, back, made, false) };
        }
        const { followed } = state;
        const told = unmoved(state, editIn(state, made), author);
        const next = this.made(
            { followed, state: told, steps: now.steps },
            made,
        );
        const left = stillGone(followedTo(state, next, made), author);
        const held = canGoOn(made) ? wholeOptions(left, made) : left;
        const played = made.kind === 'format' ? held : asPlayed(held, made);
        const last = made.kind === 'control' ? unremembered(played) : played;
        return {
            past: pastWith(
                past,
                now,
                { ...next, state: last },
                made,
                told !== state,
            ),
            state: last,
            steps: next.steps,
        };
    }

    /** The state that `made` leaves, as the end of an edit or on its own. */
    private made(now: Replayed, made: Made): Replayed {
        const one = this.goneOn(now, made);
        const alone = () => this.after(now, made);
        return one ? leftBy(now, made, one, alone) : alone();
    }

    /**
     * What a performer goes on typing in one place, or undoes there, is one edit:
     * whatever it was on the way, everyone holds what they would had it been
     * written at once. Null if `made` is an edit of its own.
     */
    private goneOn(now: Replayed, made: Made): GoneOn | null {
        const { state, steps } = now;
        const joined = canGoOn(made)
            ? goneOn(
                  steps.map((step) => step.made),
                  made,
                  (k) => isOthers(now, k),
              )
            : null;
        if (!joined) {
            return null;
        }
        const { after, before, k, one, others } = joined;
        const { before: from, followed } = steps[k];
        const start = { followed, state: from, steps: steps.slice(0, k) };
        const since = joined.since.map((i) => ({
            after: steps.at(i + 1)?.before ?? state,
            before: steps[i].before,
        }));
        const first = this.madeSince(start, before, since);
        const atOnce =
            first &&
            this.madeSince(joined.made.reduce(this.after, first), after, since);
        const told = atOnce && toldIn(state, made, atOnce.state);
        if (!told) {
            return null;
        }
        return {
            isDeletion:
                joined.made.length > 0 && (made.text === '' || one.gone !== ''),
            state: told,
            steps: atOnce.steps,
            without: () => {
                const each =
                    (before.length > 0
                        ? first
                        : this.madeSince(start, others, since)) ?? now;
                // An undo writes those again.
                const deleted = isTakenBack(made)
                    ? []
                    : addedIn(first.state, one);
                const changes = each.state.changes.filter(
                    (change) => !has(deleted, change),
                );
                return { ...each, state: { ...each.state, changes } };
            },
        };
    }

    /**
     * `edits` made to `start`, each of which did what `since` has. One that is in
     * another statement than all that is different there leaves what it did.
     * Null if there are too many others.
     */
    private madeSince(
        start: Replayed,
        edits: readonly Made[],
        since: readonly { readonly after: State; readonly before: State }[],
    ): Replayed | null {
        let now = start;
        let again = 0;
        for (const [i, made] of edits.entries()) {
            const { after, before } = since[i];
            const merged = mergedIn(before, after, now.state);
            again += merged ? 0 : 1;
            if (again > AGAIN) {
                return null;
            }
            now = merged
                ? {
                      state: merged,
                      steps: [...now.steps, { before: now.state, made }],
                  }
                : this.after(now, made);
        }
        return now;
    }

    /** The state that `made` leaves as an edit of its own. */
    private readonly after = (
        { followed, state: before, steps }: Replayed,
        made: Made,
    ): Replayed => {
        const { rest, state: laidOut } =
            made.kind === 'format'
                ? formatIn(before, made)
                : {
                      rest: [canGoOn(made) ? onlyNew(made) : made],
                      state: before,
                  };
        const left = rest.reduceRight(this.edited, laidOut);
        const state = remembered(restored(left, made));
        const isPlaying = state.playing === before.playing;
        return {
            state,
            steps: isPlaying
                ? [...steps, { before, followed, made }].slice(-STEPS)
                : [],
        };
    };

    private readonly edited = (state: State, written: Written): State => {
        const { made, state: clear } = clearOf(state, written);
        const resolver = this.paramResolver();
        const way = isLayoutIn(clear, made) ? controlEditIn : WAYS[made.kind];
        const told = settleBeside(
            way(clear, made, resolver, written.reversed),
            made.author,
            resolver,
        );
        const left = canGoOn(made)
            ? withLoneBraces(clear, untouched(clear, told, made), made)
            : told;
        // Code of their own that someone deleted and has back was no one else's.
        return made.kind === 'undo' && !written.reversed?.wasOwn
            ? putBack(clear, left, made)
            : left;
    };
}
