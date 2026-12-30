import type { FacetParamResolver } from '@shoreline/lang';
import { has, type State, textOf } from './changes';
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
import { stillGone, wholeOptions } from './optionMoves';
import { remembered } from './recalling';
import { restored } from './restoring';
import { settleBeside } from './settle';
import { controlEditIn, isLayoutIn } from './controlEditing';
import { heardIn, unremembered } from './hearing';
import { typeIn } from './typing';
import { undoIn } from './undoing';
import { putBack, untouched } from './untouched';
import { unmoved } from './unmoving';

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

/** Makes the edits of a buffer, one after another or all again on another base. */
export class Replays {
    constructor(
        private readonly paramResolver: () => FacetParamResolver | undefined,
    ) {}

    /**
     * `edits` made to `base`, which left the text of `was` when they were made:
     * as few edits as leave that text too.
     */
    again(base: Tracked, edits: readonly Made[], was: State): Now {
        const few = this.replay(base, together(edits));
        return textOf(few.state) === textOf(was)
            ? few
            : this.replay(base, edits);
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
    next(now: Now, made: Made): Now {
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
