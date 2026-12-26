import { diffEdits, type FacetParamResolver } from '@shoreline/lang';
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
    // What it changed besides the layout takes no one's code either.
    format: turnIn,
    typing: typeIn,
    undo: undoIn,
};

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

    constructor(
        public state: State,
        private readonly paramResolver: () => FacetParamResolver | undefined,
    ) {}

    get hasOpen(): boolean {
        return this.open.size > 0;
    }

    write(written: Written): void {
        this.state = this.replay(this.state, [written]);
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
        if (playing === this.state.playing) {
            return;
        }
        this.setAll((state) => playAs(state, playing, this.paramResolver()));
    }

    /**
     * None of the buffer plays any more, so an update of it is all that was in
     * it when it was asked for.
     */
    stop(): void {
        this.setAll(whole);
    }

    private setAll(change: (state: State) => State): void {
        this.state = change(this.state);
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
        playing?: string,
    ): void {
        const { plays } = compose(moment.state, author);
        const landed = play(
            moment.state,
            (change) =>
                plays.has(change) &&
                (withNeeds || [author, NOBODY].includes(change.owner)),
        );
        const base =
            playing === undefined
                ? landed
                : playAs(landed, playing, this.paramResolver());
        const { at } = moment;
        const { backlog } = this;
        this.close(moment);
        for (const other of this.open) {
            other.state = this.replay(base, backlog.slice(at, other.at));
            other.at = Math.max(at, other.at);
        }
        this.state = this.replay(base, backlog.slice(at));
    }

    private replay(base: State, edits: readonly Written[]): State {
        return edits.reduce((before, written) => {
            const { edits: left, state: laidOut } =
                written.kind === 'format'
                    ? formatted(before, written)
                    : { edits: [written], state: before };
            const next = left.reduceRight((state, each) => {
                const { made, state: clear } = clearOf(state, each);
                return WAYS[made.kind](clear, made, this.paramResolver());
            }, laidOut);
            return remembered(next);
        }, remembered(base));
    }
}

/** `state` with the layout that `written` made, and the edits that it made too. */
function formatted(
    state: State,
    written: Written,
): { edits: Written[]; state: State } {
    const { end, start, text } = written;
    const live = textOf(state);
    const after = live.slice(0, start) + text + live.slice(end);
    const next = formatIn(state, written);
    const edits = diffEdits(textOf(next), after);
    return {
        edits: edits.map((each) => ({ ...written, ...each })),
        state: next,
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
