import { diffEdits } from '@shoreline/lang';
import { type Change, fits, read } from './changes';
import { meets, placesOf } from './places';

/** Code that plays, and what it was changed to. */
interface Changed {
    readonly text: string;
    readonly given: string;
}

/**
 * What `author` changed `text` to, as changes to it: those of others that are in
 * it whole, each held by whoever made it, and the rest held by `author`. `others`
 * are what others changed in `text`, the latest last. They can hold one edit in
 * several forms, and edits that are no longer there.
 */
export function sharedAmong(
    changed: Changed,
    others: readonly Change[],
    author: string,
): readonly Change[] {
    const theirs = keptIn(changed, others);
    const places = placesOf(theirs);
    const own = restOf(changed, theirs).map((edit): Change => {
        const prior = places.findLast(({ end }) => end <= edit.start);
        const by = (prior?.change.to ?? 0) - (prior?.end ?? 0);
        return {
            from: edit.start + by,
            owner: author,
            text: edit.text,
            to: edit.end + by,
        };
    });
    return inOrder([...theirs, ...own]);
}

/**
 * Those of `others` with which least is left to change. All that fit together are
 * the first guess, as `text` can differ from `given` in more than one way: `[1, 2]`
 * became `[2, 3]` by two edits to numbers, or by one deleted and one added.
 */
function keptIn(
    changed: Changed,
    others: readonly Change[],
): readonly Change[] {
    const { given, text } = changed;
    // More than all the code there can be to change.
    const most = [text, given, ...others.map((each) => each.text)].join()
        .length;
    // How much is left to change once `cs` are made. What cuts one of them in two
    // counts for more than any amount of code.
    const leftOf = (cs: readonly Change[]) => {
        const rest = restOf(changed, cs);
        const cut = placesOf(cs).filter((place) =>
            rest.some((edit) => meets(place, edit)),
        );
        return rest.reduce(
            (sum, edit) => sum + edit.end - edit.start + edit.text.length,
            cut.length * (most + given.length),
        );
    };
    const withOne = (cs: readonly Change[], one: Change) => {
        const more = inOrder(
            others.filter((each) => each === one || cs.includes(each)),
        );
        return fits(more, 0, text.length) ? more : cs;
    };
    const latestFirst = others.toReversed();
    let kept = latestFirst.reduce(withOne, []);
    let left = leftOf(kept);
    let isDone = false;
    while (!isDone) {
        isDone = true;
        for (const one of others.filter((each) => kept.includes(each))) {
            const fewer = kept.filter((each) => each !== one);
            const leaves = leftOf(fewer);
            if (leaves <= left) {
                [kept, left, isDone] = [fewer, leaves, false];
            }
        }
        for (const one of latestFirst) {
            const more = withOne(kept, one);
            const leaves = leftOf(more);
            if (leaves < left) {
                [kept, left, isDone] = [more, leaves, false];
            }
        }
    }
    // What is still cut in two is part of what `author` wrote.
    return left < most + given.length ? kept : [];
}

/** What is left to change in what `cs` make of the code. */
const restOf = ({ given, text }: Changed, cs: readonly Change[]) =>
    diffEdits(read(text, cs, 0, text.length), given);

/** Changes from first to last, those in one place in the order they are in. */
const inOrder = (cs: readonly Change[]): readonly Change[] =>
    cs.toSorted((one, other) => one.from - other.from || one.to - other.to);
