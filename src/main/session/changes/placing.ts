import { codePieces } from '@shoreline/lang';
import {
    around,
    type Change,
    type Habits,
    has,
    type State,
    type TextEdit,
    textOf,
} from './changes';
import { readPatch } from './patches';
import { type Place, placesOf } from './places';
import {
    asOne,
    depthOf,
    give,
    isInBrackets,
    isSeparator,
    isWord,
    swap,
} from './telling';
import { codeSpan, commentAt, isClear, statementAt } from './reading';
import type { Written } from './backlog';
import { crossed, withBreaks } from './crossing';

/** Has an edit made in changes in a row, and in nothing beside them. */
export const only = (...run: readonly Change[]): Habits => ({
    ceiling: (at) => at,
    floor: (at) => at,
    joins: (change) => run.includes(change),
    precedes: () => false,
});

/** The changes that an edit is in or right beside. */
export const placesBeside = ({ changes }: State, made: TextEdit): Place[] =>
    placesOf(changes).filter(
        ({ end, start }) => made.start <= end && start <= made.end,
    );

/** Makes an edit in `run`, changes in a row, if it has any, and what it is within. */
export function habitsIn(
    state: State,
    made: TextEdit,
    run: readonly Change[],
): Habits {
    const last = run.at(-1);
    return withWords(state, made, {
        ceiling: (at) => at,
        floor: (at) => at,
        joins: (change) => run.includes(change),
        // Code added to a statement comes after what was deleted from it there,
        // and before the statements that were deleted after it.
        precedes: (change) =>
            last
                ? state.changes.indexOf(change) > state.changes.indexOf(last)
                : state.playing.slice(change.from, change.to).includes('\n'),
    });
}

/** `nearby`, with a word that the edit is made in changed whole. */
export function withWords(
    state: State,
    { end, start, text }: TextEdit,
    nearby: Habits,
): Habits {
    const { playing } = state;
    const live = textOf(state);
    const before = live[start - 1];
    const after = live[end];
    const { a, b, from, to } = around(state, { end, start, text }, nearby);
    const isFromInside =
        a === start &&
        isWord(before) &&
        (isWord(text[0] ?? after) || isWord(playing[from]));
    const isToInside =
        b === end &&
        isWord(after) &&
        (isWord(text.at(-1) ?? before) || isWord(playing[to - 1]));
    return {
        ...nearby,
        ceiling: (at) => {
            let last = at;
            if (isToInside) {
                while (isWord(playing[last])) {
                    last++;
                }
            }
            return last;
        },
        floor: (at) => {
            let first = at;
            if (isFromInside) {
                while (isWord(playing[first - 1])) {
                    first--;
                }
            }
            return first;
        },
    };
}

/**
 * Settles where the code goes that an edit left right beside a change of
 * someone else's. It can go before or after what they deleted, or be part of
 * what they wrote if the edit adds to that, and the text everyone sees is the
 * same. It goes where the author's own update reads as that text does.
 */
export function placeBeside(
    state: State,
    { author, start: at, text }: Written,
): State {
    // An edit tells nobody else's change another way.
    const kept = withBreaks(state, author);
    let next = commentedOut(
        crossed(ontoBlank(kept, author, at), author),
        author,
        at,
    );
    for (const isBefore of [true, false]) {
        const own = changeAt(next, author, at);
        const k = isBefore ? own - 1 : own;
        const theirs = isBefore ? k : k + 1;
        const [one, other] = [next.changes[k], next.changes[k + 1]];
        if (
            own !== -1 &&
            one &&
            other &&
            one.to === other.from &&
            next.changes[theirs].owner !== author
        ) {
            // A deletion and a comment go on from nothing that others wrote.
            const canGoOn = text !== '' && !isNote(next.changes[own].text);
            const taking = give(next, theirs, author);
            const back = state.playing.slice(one.from, other.to);
            const beyond = next.changes[isBefore ? k - 1 : k + 2];
            // Blank space alone does not put back part of a longer deletion.
            const isPart =
                back.trim() === '' &&
                beyond?.owner === next.changes[theirs].owner &&
                (isBefore ? beyond.to === one.from : beyond.from === other.to);
            const isPutBack = one.text + other.text === back && !isPart;
            const { end, start } = placesOf(next.changes)[theirs];
            // Only what their code goes on into is theirs further off.
            const ways =
                start <= at + text.length && at <= end
                    ? [
                          next,
                          newPast(next, k),
                          swap(next, k),
                          canGoOn ? taking : next,
                      ]
                    : [];
            const isGood = (each: State) =>
                isClear(each, k, author) &&
                each.changes.every(
                    (change, i) =>
                        i <= k + 1 ||
                        has(next.changes, change) ||
                        isClear(each, i - 1, author),
                );
            next = isPutBack
                ? taking
                : (ways.find(isGood) ??
                  (canGoOn && goesOn(next, own, theirs)
                      ? asOne(taking, k)
                      : next));
        }
    }
    return next;
}

/**
 * `state` with the statements that start in change `k`, or the comment that it
 * ends with, after what others deleted right after it. The end of the statement
 * before them stays before that.
 */
function newPast(state: State, k: number): State {
    const { changes } = state;
    const own = changes[k];
    const { end, start } = placesOf(changes)[k];
    let last = k;
    while (
        changes[last + 1]?.from === changes[last].to &&
        changes[last + 1].owner !== own.owner &&
        changes[last + 1].text === ''
    ) {
        last++;
    }
    const { slots } = readPatch(textOf(state)).tree;
    const first = slots.findIndex(
        ({ span }) => start <= span.start && span.start < end,
    );
    const before = first > 0 ? slots[first - 1] : undefined;
    const code = codePieces(own.text).pieces.at(-1)?.end ?? 0;
    const length =
        first === -1
            ? code
            : before
              ? before.span.start + before.sourceText.trimEnd().length - start
              : 0;
    const { text } = own;
    const at = changes[last].to;
    const told = [
        { ...own, text: text.slice(0, Math.max(0, length)) },
        ...changes.slice(k + 1, last + 1),
        { ...own, from: at, text: text.slice(Math.max(0, length)), to: at },
    ].filter((each) => each.from < each.to || each.text !== '');
    return last === k || text.slice(length).trim() === ''
        ? state
        : { ...state, changes: changes.toSpliced(k, last + 1 - k, ...told) };
}

/** Whether some text is comments, or the start of one, and no code. */
function isNote(text: string): boolean {
    const { comments, pieces } = codePieces(text);
    return comments.length > 0 && pieces.length === 0;
}

/** `state` with a line that is new as the author's, where they comment it out. */
function commentedOut(state: State, author: string, at: number): State {
    const k = changeAt(state, author, at);
    const [own, theirs] = placesOf(state.changes).slice(k);
    const live = textOf(state);
    const isLine =
        k !== -1 &&
        /(?:^|\n)\s*\/\/[^\n]*$/.test(own.change.text) &&
        /(?:^|\n)[ \t]*\/\/[^\n]*$/.test(live.slice(0, own.end)) &&
        theirs?.start === own.end &&
        theirs.change.from === own.change.to &&
        /^[^\n]*\S/.test(theirs.change.text) &&
        (theirs.change.text.includes('\n') ||
            /^(\n|$)/.test(live.slice(theirs.end)));
    return isLine ? give(state, k + 1, author) : state;
}

/** `state` with something else in place of what change `k` reads. */
const withText = (state: State, k: number, text: string): State => ({
    ...state,
    changes: state.changes.with(k, { ...state.changes[k], text }),
});

/**
 * Code right beside a deletion, as on the other side of it if the blank line
 * that the code is on is there.
 */
function ontoBlank(state: State, author: string, at: number): State {
    const { changes } = state;
    const k = changeAt(state, author, at);
    const side = [-1, 1].find((by) => {
        const [gone, blank] = [changes.at(k + by), changes.at(k + 2 * by)];
        return (
            k + 2 * by >= 0 &&
            gone?.text === '' &&
            blank?.text === '\n' &&
            blank.owner !== author &&
            (by < 0 ? blank.to === gone.from : gone.to === blank.from)
        );
    });
    if (k === -1 || !side) {
        return state;
    }
    // In the author's update the line can have the code before it on it. They
    // may not be done with theirs, so any other is in its place to find out.
    const first = Math.min(k, k + side);
    const isGood = (each: State) => {
        const own = each.changes.findIndex(
            ({ owner, text }) => owner === author && text === changes[k].text,
        );
        const code = changes[k].text.replace(/\S(?:[^]*\S)?/, '0');
        return isClear(withText(each, own, code), first, author);
    };
    const onto = swap(state, first);
    return isGood(state) && !isGood(onto) ? state : onto;
}

/**
 * What someone else deleted at the end of a statement goes with the rest of it
 * once the author deletes or replaces that. It would be left on the statement
 * before. So does the end of a call or list whose start the author deletes, and
 * what was in one that is all gone.
 */
export function withRest(state: State, author: string): State {
    const { playing } = state;
    const { slots } = readPatch(playing).tree;
    let next = state;
    let first = 0;
    let last = -1;
    let written = '';
    state.changes.forEach(({ from, owner, text, to }, k) => {
        const isBeside = from === last;
        const gone = playing.slice(from, to);
        const isClosing =
            depthOf(gone) < 0 &&
            depthOf(written) - depthOf(playing.slice(first, from)) <=
                depthOf(gone);
        const isRest =
            isBeside &&
            text === '' &&
            owner !== author &&
            (isClosing ||
                isInBrackets(playing, state.changes[k], {
                    from: first,
                    to: goneTo(state.changes, k),
                }) ||
                slots.some(({ sourceText, span: { start } }) => {
                    const end = start + sourceText.trimEnd().length;
                    return (
                        first <= start &&
                        start < from &&
                        from < end &&
                        isSeparator(playing.slice(end, to))
                    );
                }));
        if (isRest) {
            next = give(next, k, author);
        }
        if (owner === author || isRest) {
            first = isBeside ? first : from;
            written = isBeside ? written + text : text;
            last = to;
        } else {
            last = -1;
        }
    });
    return next;
}

/** Where what is gone together with change `k` ends in what plays. */
function goneTo(changes: readonly Change[], k: number): number {
    const { to } = changes[k];
    const next = changes.at(k + 1);
    return next?.from === to && next.text === '' ? goneTo(changes, k + 1) : to;
}

/** Whether the code of change `k` is in what change `theirs` starts. */
export function goesOn(state: State, k: number, theirs: number): boolean {
    const { end, start } = placesOf(state.changes)[theirs];
    const live = readPatch(textOf(state));
    const isAll = () => true;
    const first =
        commentAt(live, state, k, isAll)?.start ??
        statementAt(live, codeSpan(state, k, isAll).start)?.span.start ??
        -1;
    return state.changes[k].text.trim() !== '' && start <= first && first < end;
}

/** The change by `author` with code at `at` in the text everyone sees. */
const changeAt = ({ changes }: State, author: string, at: number): number =>
    placesOf(changes).findIndex(
        ({ change, end, start }) =>
            change.owner === author &&
            change.text !== '' &&
            start <= at &&
            at <= end,
    );
