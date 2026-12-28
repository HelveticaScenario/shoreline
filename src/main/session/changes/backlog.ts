import type { EditKind } from '../../../shared/sessionTypes';
import type { TextEdit } from './changes';
import type { Reversed } from './reversing';
import { entryIn } from './telling';

/** An edit, with who made it and how. */
export interface Written extends TextEdit {
    readonly author: string;
    readonly kind: EditKind;
    /** What it takes back, if it undoes an edit that is remembered. */
    readonly reversed?: Reversed;
}

/** An edit that was made, with the text that it replaced. */
export interface Made extends Written {
    readonly gone: string;
}

/** Whether an edit undoes or redoes one that was typed. */
export const isTakenBack = ({ kind }: Written): boolean =>
    kind === 'undo' || kind === 'redo';

/** Whether an edit can be part of one that its author made before. */
export const canGoOn = (made: Written): boolean =>
    made.kind === 'typing' || isTakenBack(made);

const growthOf = ({ end, start, text }: TextEdit) =>
    text.length - (end - start);

const moved = <T extends Written>(made: T, by: number): T => ({
    ...made,
    end: made.end + by,
    start: made.start + by,
});

/** Whether `next` is neither in nor right beside what `made` wrote. */
const isApart = ({ start, text }: TextEdit, next: TextEdit) =>
    next.end < start || start + text.length < next.start;

/**
 * Whether none of `later`, written in turn since `made`, is in it, or beside it
 * where `next` writes more there, or between the two.
 */
function isLeft(
    made: Written,
    later: readonly Later[],
    edits: readonly Written[],
    next: Written,
): boolean {
    const isDeletion = next.text === '';
    let at = made;
    for (const [i, each] of edits.entries()) {
        const isBeside =
            isDeletion &&
            (each.end <= at.start || at.start + at.text.length <= each.start);
        const isOnSide = later[i].isAfter
            ? at.start + at.text.length <= each.start
            : each.end <= at.start;
        if (!isOnSide || (!isBeside && !isApart(at, each))) {
            return false;
        }
        at = later[i].isAfter ? at : moved(at, growthOf(each));
    }
    return true;
}

/** `made` and then `next` beside it as one edit, or null if they are two. */
export function joined(made: Made, next: Made): Made | null {
    const isOne = made.author === next.author && [made, next].every(canGoOn);
    if (!isOne) {
        return null;
    }
    const first = made.start - next.start;
    const beyond = Math.max(0, next.end - (made.start + made.text.length));
    return {
        ...made,
        end: made.end + beyond,
        gone:
            next.gone.slice(0, Math.max(0, first)) +
            made.gone +
            next.gone.slice(next.gone.length - beyond),
        // Two that are undone take back more than either did.
        reversed:
            made.reversed?.wasOwn === next.reversed?.wasOwn
                ? made.reversed
                : undefined,
        start: Math.min(made.start, next.start),
        text:
            made.text.slice(0, Math.max(0, -first)) +
            next.text +
            made.text.slice(Math.max(0, next.end - made.start)),
    };
}

/** An edit without the lines and entries that it leaves as they were. */
function withoutSame(made: Made): Made {
    const { gone, text } = made;
    if (gone === text) {
        return { ...made, end: made.start, gone: '', text: '' };
    }
    const isEnd = (all: string, at: number) =>
        at === 0 ||
        at === all.length ||
        /[\s,]/.test(all.slice(at - 1, at + 1));
    // `gate: ` does not end as `fm: 1, ` does.
    const isLoose = (code: string, at: number) =>
        at < 0 || at >= code.length || /[\s,]/.test(code[at]);
    const least = Math.min(gone.length, text.length);
    let head = 0;
    while (head < least && gone[head] === text[head]) {
        head++;
    }
    while (
        !isEnd(gone, head) ||
        !isEnd(text, head) ||
        !isBalanced(gone.slice(0, head))
    ) {
        head--;
    }
    const [end, last] = [gone.length, text.length];
    let tail = 0;
    while (
        tail < least - head &&
        gone[end - tail - 1] === text[last - tail - 1]
    ) {
        tail++;
    }
    while (
        !isEnd(gone, end - tail) ||
        !isEnd(text, last - tail) ||
        (tail > 0 &&
            isLoose(gone, end - tail - 1) !== isLoose(text, last - tail - 1)) ||
        !isBalanced(gone.slice(end - tail))
    ) {
        tail--;
    }
    return {
        ...made,
        end: made.end - tail,
        gone: gone.slice(head, end - tail),
        start: made.start + head,
        text: text.slice(head, last - tail),
    };
}

/** An edit as what is new in it, where it leaves the rest as it was. */
export function onlyNew(made: Made): Made {
    const { gone, start, text } = made;
    // `0.25` and `-25` are other values than `25`, not that and something new.
    const isAt = (at: number) =>
        at > 0 && !/^(?:[\w$]{2}|[-.\d]{2})/.test(text.slice(at - 1));
    const { length } = gone;
    const before = text.length - length;
    if (text.startsWith(gone) && isAt(length)) {
        const at = start + length;
        const added = text.slice(length);
        return { ...made, end: at, gone: '', start: at, text: added };
    }
    if (text.endsWith(gone) && isAt(before)) {
        const added = text.slice(0, before);
        return { ...made, end: start, gone: '', text: added };
    }
    return withoutSame(made);
}

/** Whether every bracket in some code is closed in it. */
function isBalanced(code: string): boolean {
    let depth = 0;
    for (const [bracket] of code.matchAll(/[()[\]{}]/g)) {
        depth += /[([{]/.test(bracket) ? 1 : -1;
        if (depth < 0) {
            return false;
        }
    }
    return depth === 0;
}

/**
 * `one`, which is `made` and then `next`, as two edits where `next` deletes code
 * that reads as some of what `made` wrote: that is not what was there. Null where
 * it is one.
 */
function asTwo(made: Made, next: Made, one: Made): readonly Made[] | null {
    const same = (each: Made) =>
        each.text.length - withoutSame(each).text.length;
    if (
        next.text !== '' ||
        one.gone.length === made.gone.length ||
        same(one) <= same(made)
    ) {
        return null;
    }
    const { length } = one.text;
    const isAfter = next.start < made.start;
    const at = isAfter ? one.end : one.start;
    const typed = { ...one, end: at, gone: '', start: at };
    const gone = { ...one, text: '' };
    return [typed, isAfter ? gone : moved(gone, length)];
}

/** Someone's edit since `one`, as it is once `one` is made before it. */
interface Later {
    readonly made: Made;
    /** Whether it is further on than that. */
    readonly isAfter: boolean;
    /** Which edit it is. */
    readonly k: number;
}

/**
 * Whether `next` is no part of `made`, as its author moved code between the two:
 * `made` took out some that they have put elsewhere since, so `next` is not in
 * place of that, or `next` puts back what they took out since.
 */
function isMoved(made: Made, later: readonly Later[], next: Made): boolean {
    const [gone, back] = [entryIn(made.gone), entryIn(next.text)];
    const since = later
        .map((each) => each.made)
        .filter(({ author }) => author === made.author);
    return (
        (gone !== '' &&
            next.text !== '' &&
            since.some(
                (each) => each.gone === '' && each.text.includes(gone),
            )) ||
        // A value can be written in two places.
        (/[([{:]/.test(back) &&
            since.some((each) => entryIn(each.gone) === back))
    );
}

interface Joined {
    /** Which edit it goes on with. */
    readonly k: number;
    readonly one: Made;
    /** That one, or the two that it is told as. */
    readonly edits: readonly Made[];
    readonly later: readonly Later[];
}

function joinedIn(
    edits: readonly Made[],
    next: Made,
    isOthers: (k: number) => boolean,
): Joined | null {
    let later: Later[] = [];
    let each = next;
    for (let k = edits.length - 1; k >= 0; k--) {
        const made = edits[k];
        const isAfter = each.end <= made.start;
        // What is deleted right beside what someone else wrote is none of that.
        const isDeletion =
            each.text === '' &&
            made.author !== each.author &&
            (isAfter || made.start + made.text.length <= each.start);
        if (!isDeletion && !isApart(made, each)) {
            const one = joined(made, each);
            if (
                !one ||
                isOthers(k) ||
                isMoved(made, later, each) ||
                !isLeft(made, later, edits.slice(k + 1), each)
            ) {
                return null;
            }
            const two = asTwo(made, each, one);
            if (two && made.gone === '') {
                return null;
            }
            // The two can be beside what they wrote before both.
            const both = two
                ? null
                : joinedIn(edits.slice(0, k), one, isOthers);
            return both
                ? { ...both, later: [...both.later, ...later] }
                : { edits: two ?? [one], k, later, one };
        }
        later = [
            { isAfter, k, made: isAfter ? moved(made, growthOf(each)) : made },
            ...later,
        ];
        each = isAfter ? each : moved(each, -growthOf(made));
    }
    return null;
}

/** An edit and those since, with what its author wrote there since in it. */
export interface GoneOn {
    /** Which edit it is. */
    readonly k: number;
    readonly one: Made;
    /** Those since, as they are without it. */
    readonly others: readonly Made[];
    /** Which edits those are. */
    readonly since: readonly number[];
    /** Those of them that are made before it, itself, and those after it. */
    readonly before: readonly Made[];
    readonly made: readonly Made[];
    readonly after: readonly Made[];
}

/**
 * `next`, written after `edits`, as part of what its author wrote where it is,
 * or null if they wrote nothing there, or someone else wrote there since. What
 * an edit that `isOthers` has wrote is someone else's too.
 */
export function goneOn(
    edits: readonly Made[],
    next: Made,
    isOthers: (k: number) => boolean = () => false,
): GoneOn | null {
    const found = joinedIn(edits, next, isOthers);
    if (!found) {
        return null;
    }
    const { edits: told, k, later, one } = found;
    const others = later.map(({ isAfter, made }) =>
        isAfter ? moved(made, -growthOf(one)) : made,
    );
    const both = { k, one, others, since: later.map((each) => each.k) };
    if (one.gone === one.text) {
        return { ...both, after: [], before: others, made: [] };
    }
    if (one.text !== '') {
        const after = later.map((each) => each.made);
        return { ...both, after, before: [], made: told };
    }
    // Part of it can be gone where the others wrote, but never all of it, so it
    // is deleted after they did.
    const by = later
        .filter(({ isAfter }) => !isAfter)
        .reduce((sum, { made }) => sum + growthOf(made), 0);
    const last = moved(one, by);
    return { ...both, after: [], before: others, made: [last], one: last };
}

/**
 * `edits` with what each performer goes on typing in one place as one, unless
 * someone else writes there meanwhile. They leave the same text.
 */
export const together = (edits: readonly Made[]): readonly Made[] =>
    edits.reduce<readonly Made[]>((all, next) => {
        const one = goneOn(all, next);
        return one
            ? [...all.slice(0, one.k), ...one.before, ...one.made, ...one.after]
            : [...all, next];
    }, []);
