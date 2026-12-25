import type { FacetParamResolver, SourceSpan } from '@shoreline/lang';
import { move, play, type State } from './changes';
import { hunksOf } from './hunks';
import { readPatch } from './patches';
import { NOBODY, type Typed, typeIn } from './typing';
import { compose } from './needs';

/** The buffer as it was when someone asked for an update, until it lands. */
export class Moment {
    /** What has been typed since. */
    readonly since: Typed[] = [];

    constructor(public state: State) {}
}

/** What plays, statement by statement, in the order it ran. */
export type Statements = ReadonlyMap<string, string>;

/** The playing buffer over time: what plays of it, and whose the rest is. */
export class Timeline {
    private readonly open = new Set<Moment>();

    constructor(
        public state: State,
        private readonly paramResolver: () => FacetParamResolver | undefined,
    ) {}

    type(typed: Typed): void {
        this.state = typeIn(this.state, typed, this.paramResolver());
        for (const moment of this.open) {
            moment.since.push(typed);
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

    /** Takes `statements` as what plays, after a control moved. */
    playingIs(statements: Statements): void {
        this.state = playAs(this.state, statements);
        for (const moment of this.open) {
            moment.state = playAs(moment.state, statements);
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

    private replay(base: State, edits: readonly Typed[]): State {
        return edits.reduce(
            (state, typed) => typeIn(state, typed, this.paramResolver()),
            base,
        );
    }
}

/** `state` once `statements` play, with the text everyone sees as it was. */
export function playAs(state: State, statements: Statements): State {
    let next = state;
    for (const slot of statementsIn(state.playing)) {
        const now = readPatch(next.playing).tree.byId.get(slot.id);
        const text = statements.get(slot.id);
        if (now && now.sourceText !== text) {
            next = replace(next, now.span, text ?? '');
        }
    }
    let at = 0;
    for (const [id, text] of statements) {
        const slot = readPatch(next.playing).tree.byId.get(id);
        if (slot) {
            at = slot.span.end;
        } else {
            const added = at === 0 ? `${text}\n` : `\n${text}`;
            next = move(next, [at, at], added, NOBODY);
            at += added.length;
        }
    }
    const found = statementsIn(next.playing);
    const isPlaying =
        found.length === statements.size &&
        found.every(({ id, sourceText }) => statements.get(id) === sourceText);
    // What plays is known, so nothing about whose an edit is can stand on less.
    return isPlaying
        ? next
        : replace(
              state,
              { end: state.playing.length, start: 0 },
              [...statements.values()].join('\n'),
          );
}

const statementsIn = (text: string) =>
    readPatch(text).tree.slots.filter(({ kind }) => kind !== 'type');

/** What plays at `span` is `text`, moved a token at a time. */
function replace(
    state: State,
    { end, start }: SourceSpan,
    text: string,
): State {
    const { playing } = state;
    return hunksOf(
        playing,
        { a: 0, b: text.length, from: start, to: end },
        text,
    )
        .toReversed()
        .reduce(
            (next, { a, b, from, to }) =>
                move(next, [from, to], text.slice(a, b), NOBODY),
            state,
        );
}
