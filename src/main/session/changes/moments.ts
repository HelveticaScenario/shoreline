import { diffEdits, type FacetParamResolver } from '@shoreline/lang';
import {
    type Change,
    move,
    NOBODY,
    play,
    type State,
    updateOf,
} from './changes';
import { turnIn } from './turning';
import { typeIn, type Written } from './typing';
import { undoIn } from './undoing';
import { compose } from './needs';

/** The buffer as it was when someone asked for an update, until it lands. */
export class Moment {
    /** What has been written since. */
    readonly since: Written[] = [];

    constructor(public state: State) {}
}

const WAYS = { control: turnIn, typing: typeIn, undo: undoIn };

/** The playing buffer over time: what plays of it, and whose the rest is. */
export class Timeline {
    private readonly open = new Set<Moment>();

    constructor(
        public state: State,
        private readonly paramResolver: () => FacetParamResolver | undefined,
    ) {}

    write(written: Written): void {
        this.state = this.replay(this.state, [written]);
        for (const moment of this.open) {
            moment.since.push(written);
        }
    }

    /** Remembers the buffer as it is, until `close`. */
    mark(): Moment {
        const moment = new Moment(this.state);
        this.open.add(moment);
        return moment;
    }

    close(moment: Moment): void {
        this.open.delete(moment);
    }

    /** Takes `playing` as what plays, after a control moved. */
    playingIs(playing: string): void {
        this.state = playAs(this.state, playing);
        for (const moment of this.open) {
            moment.state = playAs(moment.state, playing);
        }
    }

    /** The update that `author` asked for at `moment` plays. */
    land(moment: Moment, author: string, withNeeds: boolean): void {
        const brought = withNeeds
            ? compose(moment.state, author, withNeeds).plays
            : null;
        // Nothing of anyone else's plays unless they asked to bring it in.
        const base = play(
            moment.state,
            (change) =>
                change.owner === author || (brought?.has(change) ?? false),
        );
        const { length } = moment.since;
        for (const other of this.open) {
            if (other !== moment) {
                const later = length - other.since.length;
                other.state = this.replay(base, moment.since.slice(0, later));
            }
        }
        this.state = this.replay(base, moment.since);
        this.open.delete(moment);
    }

    private replay(base: State, edits: readonly Written[]): State {
        return edits.reduce(
            (state, written) =>
                WAYS[written.kind](state, written, this.paramResolver()),
            base,
        );
    }
}

/** `state` once `playing` plays, with the text everyone sees as it was. */
export function playAs(state: State, playing: string): State {
    if (playing === state.playing) {
        return state;
    }
    // The control wrote its value in the text before it was heard to move.
    const written = state.changes.find(
        (change) => updateOf(state, (each) => each === change) === playing,
    );
    return written
        ? play(state, (change) => change === written)
        : diffEdits(state.playing, playing)
              .toReversed()
              .reduce(
                  (next, { end, start, text }) =>
                      move(next, [start, end], text, NOBODY, isLine),
                  state,
              );
}

/** Whether a change starts a line, so that nothing before it is added to it. */
const isLine = ({ text }: Change) => text.startsWith('\n');
