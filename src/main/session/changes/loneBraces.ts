import { isTakenBack, type Written } from './backlog';
import {
    type Change,
    commit,
    has,
    isMark,
    rebase,
    type State,
    textOf,
} from './changes';
import { hasCode } from './finding';
import { bracesIn, isBrace, isParted } from './marks';
import { type Place, placesOf } from './places';
import { entryIn } from './telling';
import { heldBy } from './untouched';

/** Where the brace of a change is in the text everyone sees. */
const braceAt = ({ change, start }: Place) =>
    start + change.text.search(/[{}]/);

/**
 * `after`, which `made` to `before` left, with a brace that its author left
 * without the other one of its pair theirs. The options between them are still
 * whoever wrote them's, as braces are nobody's in particular.
 */
export function withLoneBraces(
    before: State,
    after: State,
    made: Written,
): State {
    const { author, end, start, text } = made;
    if (isTakenBack(made)) {
        return after;
    }
    const [was, now] = [before, after].map(({ changes }) => placesOf(changes));
    /** Where the brace of a change is now, or null if it is gone. */
    const nowAt = (k: number): Place | null => {
        const at = braceAt(was[k]);
        if (start <= at && at < end) {
            return null;
        }
        const to = at < start ? at : at + text.length - (end - start);
        return now.find((place) => place.start <= to && to < place.end) ?? null;
    };
    const isLone = ({ change, k }: Place) =>
        !bracesIn(after).flat().includes(k) &&
        isMark(after.playing, change) &&
        isBrace(change);
    for (const pair of bracesIn(before)) {
        const [open, close] = pair.map(nowAt);
        const isOpenTheirs =
            open !== null &&
            open.change.owner === author &&
            was[pair[0]].change.owner !== author &&
            !isParted(after, open.change);
        const left =
            (open === null) !== (close === null)
                ? (open ?? close)
                : isOpenTheirs
                  ? close
                  : null;
        if (
            left &&
            left.change.owner !== author &&
            (isLone(left) || isOpenTheirs)
        ) {
            const theirs = heldBy(after, left.k, author);
            return keptBeside(before, theirs, made);
        }
    }
    return after;
}

/**
 * `after` with the new options that `made` deleted no more than a brace from as
 * whoever wrote them held them, and not its author's.
 */
function keptBeside(before: State, after: State, made: Written): State {
    const { author, end, start } = made;
    if (
        made.text !== '' ||
        !/^[\s{}]+$/.test(textOf(before).slice(start, end))
    ) {
        return after;
    }
    const { changes } = after;
    const isNew = (change: Change) =>
        change.owner === author &&
        change.from === change.to &&
        hasCode(change.text) &&
        !has(before.changes, change);
    const first = changes.findIndex(isNew);
    const last = changes.findLastIndex(isNew);
    const run = changes.slice(first, last + 1);
    const text = run.map((change) => change.text).join('');
    const was = before.changes.find(
        (change) =>
            change.owner !== author && entryIn(change.text) === entryIn(text),
    );
    if (first === -1 || !run.every(isNew) || !was) {
        return after;
    }
    const { from } = run[0];
    const landed = commit(after, (change) => run.includes(change));
    return rebase(
        landed,
        [from, from + text.length],
        '',
        was.owner,
        () => false,
    );
}
