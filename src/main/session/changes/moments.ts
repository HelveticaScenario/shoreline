import type { FacetParamResolver, SourceSpan } from '@shoreline/lang';
import { type Change, move, NOBODY, play, read, type State } from './changes';
import { hunksOf } from './hunks';
import { readPatch } from './patches';
import { turnIn } from './turning';
import { type Typed, typeIn } from './typing';
import { compose } from './needs';

/** An edit that someone typed, or that a control they moved wrote. */
export interface Written extends Typed {
    readonly isControl: boolean;
}

/** The buffer as it was when someone asked for an update, until it lands. */
export class Moment {
    /** What has been written since. */
    readonly since: Written[] = [];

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

    private replay(base: State, edits: readonly Written[]): State {
        return edits.reduce(
            (state, written) =>
                written.isControl
                    ? turnIn(state, written, this.paramResolver())
                    : typeIn(state, written, this.paramResolver()),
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
            const written = changeTo(next, now.span, text);
            next = written
                ? play(next, (change) => change === written)
                : replace(next, now.span, text ?? '');
        }
    }
    let at = 0;
    for (const [id, text] of statements) {
        const slot = readPatch(next.playing).tree.byId.get(id);
        if (slot) {
            at = slot.span.end;
        } else {
            const added = at === 0 ? `${text}\n` : `\n${text}`;
            next = move(next, [at, at], added, NOBODY, isLine);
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

/** Whether a change starts a line, so that nothing before it is added to it. */
const isLine = ({ text }: Change) => text.startsWith('\n');

/** The change that makes what plays at `span` read as `text`, if one does. */
const changeTo = (
    { changes, playing }: State,
    { end, start }: SourceSpan,
    text: string | undefined,
) =>
    changes.find(
        (change) =>
            start <= change.from &&
            change.to <= end &&
            read(playing, [change], start, end) === text,
    );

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
                move(next, [from, to], text.slice(a, b), NOBODY, isLine),
            state,
        );
}
