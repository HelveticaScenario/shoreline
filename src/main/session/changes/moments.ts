import type { FacetParamResolver } from '@shoreline/lang';
import {
    type Change,
    move,
    NOBODY,
    play,
    type State,
    textOf,
    updateOf,
} from './changes';
import { withWritten, type Written } from './backlog';
import { clearOf } from './clearing';
import { formatIn } from './formatting';
import { remembered } from './recalling';
import { turnIn } from './turning';
import { typeIn } from './typing';
import { undoIn } from './undoing';
import { type Step, unwritten } from './unwriting';
import { holderOf, movesIn } from './adding';
import { compose } from './needs';
import { settle } from './settle';

/** The buffer as it was when someone asked for an update, until it lands. */
export class Moment {
    constructor(
        public state: State,
        /** How many edits of the backlog were made before it. */
        public at: number,
    ) {}
}

const WAYS = {
    control: turnIn,
    // What it changes besides the layout takes no one's code either.
    format: turnIn,
    typing: typeIn,
    undo: undoIn,
};

/** A state, and the latest edits that led to it since what plays changed. */
interface Replayed {
    readonly state: State;
    readonly steps: readonly Step[];
}

/** How many edits back an undo is looked for whole. */
const STEPS = 500;

/** `state` with all of the text playing. */
const whole = (state: State): State => ({
    changes: [],
    playing: textOf(state),
    taken: [],
});

/** A buffer over time: what plays of it, and whose the rest is. */
export class Timeline {
    private readonly open = new Set<Moment>();
    /** What was written since the first moment that is open. */
    private backlog: Written[] = [];
    private steps: readonly Step[] = [];

    constructor(
        public state: State,
        private readonly paramResolver: () => FacetParamResolver | undefined,
    ) {}

    get hasOpen(): boolean {
        return this.open.size > 0;
    }

    write(written: Written): void {
        this.become(this.replay(this.state, [written], this.steps));
        if (this.hasOpen) {
            this.backlog = withWritten(
                this.backlog,
                written,
                Math.max(...[...this.open].map(({ at }) => at)),
            );
        }
    }

    /** Remembers the buffer as it is, until `close`. */
    mark(): Moment {
        const moment = new Moment(this.state, this.backlog.length);
        this.open.add(moment);
        return moment;
    }

    close(moment: Moment): void {
        this.open.delete(moment);
        if (!this.hasOpen) {
            this.backlog = [];
        }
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
                ? playAs(state, playing, this.paramResolver())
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

    private setAll(change: (state: State) => State): void {
        this.become({ state: change(this.state), steps: [] });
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
        const { plays } = compose(moment.state, author);
        const landed = play(
            moment.state,
            (change) =>
                plays.has(change) &&
                (withNeeds || [author, NOBODY].includes(change.owner)),
        );
        const base = playAs(landed, playing, this.paramResolver());
        const { at } = moment;
        const { backlog } = this;
        this.close(moment);
        for (const other of this.open) {
            other.state = this.replay(base, backlog.slice(at, other.at)).state;
            other.at = Math.max(at, other.at);
        }
        this.become(this.replay(base, backlog.slice(at)));
    }

    private become({ state, steps }: Replayed): void {
        this.state = state;
        this.steps = steps;
    }

    /** `edits` made to `base`, to which `steps` led. */
    private replay(
        base: State,
        edits: readonly Written[],
        steps: readonly Step[] = [],
    ): Replayed {
        return edits.reduce(
            (now, written) => {
                const before = now.state;
                const state = remembered(this.after(now, written));
                const isPlaying = state.playing === before.playing;
                return {
                    state,
                    steps: isPlaying
                        ? [...now.steps, { before, written }].slice(-STEPS)
                        : [],
                };
            },
            { state: remembered(base), steps },
        );
    }

    /** The state that `written` leaves. */
    private after({ state, steps }: Replayed, written: Written): State {
        if (written.kind === 'format') {
            const { rest, state: laidOut } = formatIn(state, written);
            return rest.reduceRight(this.edited, laidOut);
        }
        const undone =
            written.kind === 'undo'
                ? unwritten(
                      state,
                      written,
                      steps,
                      (...all) => this.replay(...all).state,
                  )
                : null;
        return undone ?? this.edited(state, written);
    }

    private readonly edited = (state: State, written: Written): State => {
        const { made, state: clear } = clearOf(state, written);
        return WAYS[made.kind](clear, made, this.paramResolver());
    };
}

/** `state` once `playing` plays, with the text everyone sees as it was. */
export function playAs(
    state: State,
    playing: string,
    paramResolver?: FacetParamResolver,
): State {
    if (playing === state.playing) {
        return state;
    }
    // The control wrote its value in the text before it was heard to move.
    const written = state.changes.find(
        (change) => updateOf(state, (each) => each === change) === playing,
    );
    return written
        ? play(state, (change) => change === written)
        : movesIn(state.playing, playing)
              .toReversed()
              .reduce((next, { end, start, text }) => {
                  const holder =
                      start === end ? holderOf(next, start, text) : NOBODY;
                  const moved = move(next, [start, end], text, holder, isLine);
                  return holder === NOBODY
                      ? moved
                      : settle(moved, holder, paramResolver);
              }, state);
}

/** Whether a change starts a line, so that nothing before it is added to it. */
const isLine = ({ text }: Change) => text.startsWith('\n');
