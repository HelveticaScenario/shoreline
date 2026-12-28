import type { Written } from './backlog';
import {
    type Change,
    commit,
    growth,
    has,
    NOBODY,
    read,
    rebase,
    type State,
    textOf,
} from './changes';
import { hasCode } from './finding';
import { readPatch } from './patches';
import { type Place, placesOf } from './places';
import { waysOf } from './recalling';
import { entryIn, isWhole } from './telling';

/**
 * `after`, which `made` to `before` left, with the code that its author holds in
 * it but did not write, and that someone else did, that one's still. What plays
 * can come back around that, so that it is another change.
 */
export function untouched(before: State, after: State, made: Written): State {
    const { author, end, start, text } = made;
    const written = start + text.length;
    const were = placesOf(before.changes).filter(
        ({ change: { owner } }) => owner !== author && owner !== NOBODY,
    );
    const by = growth([{ from: start, owner: author, text, to: end }]);
    // Code that goes on right where the edit was made is part of what it changed,
    // and so is code that it commented out or in.
    const parts = [text, textOf(before).slice(start, end)];
    const isSpaced = (edge: RegExp) =>
        parts.every(
            (part) =>
                part === '' || (edge.test(part) && !/\/[/*]|\*\//.test(part)),
        );
    const holderOf = ({ change, start: from }: Place) => {
        const first = from + change.text.search(/[^\s,]/);
        const last = from + change.text.trimEnd().replace(/,$/, '').length;
        const isApart =
            (last <= start && isSpaced(/^[\s,]/)) ||
            (written <= first && isSpaced(/[\s,]$/));
        if (!isApart) {
            return undefined;
        }
        const back = written <= first ? by : 0;
        const was = were.find(
            (each) => each.start <= first - back && last - back <= each.end,
        );
        // Whoever takes out some of what someone wrote has what is left of it.
        const isCut = was && was.start < end && start < was.end && start < end;
        return isCut ? undefined : was?.change.owner;
    };
    return placesOf(after.changes).reduceRight((next, place) => {
        const { change, k } = place;
        const isNew =
            change.owner === author &&
            hasCode(change.text) &&
            !has(before.changes, change);
        const holder = isNew ? holderOf(place) : undefined;
        return holder ? heldBy(next, k, holder) : next;
    }, after);
}

const LEAD = /^[\s,]*/;
const TAIL = /[\s,]*$/;

const isInsertion = ({ from, to }: Change) => from === to;

/**
 * `state`, which someone's undo left, with an entry that they put back past what
 * others added and deleted where it was told as put back there. The value that
 * someone else had given it is that one's again.
 */
export function putBack(
    before: State,
    state: State,
    { author }: Written,
): State {
    const { changes, playing } = state;
    for (const [i, gone] of changes.entries()) {
        if (
            gone.owner !== author ||
            gone.text !== '' ||
            !hasCode(playing.slice(gone.from, gone.to))
        ) {
            continue;
        }
        for (let k = i + 1; k < changes.length; k++) {
            // All that plays between the two is deleted.
            if (changes[k].from !== changes[k - 1].to) {
                break;
            }
            const isBack =
                changes[k].owner === author &&
                isInsertion(changes[k]) &&
                hasCode(changes[k].text);
            const next = isBack ? withBack(state, i, k) : state;
            if (next !== state) {
                return next;
            }
            if (!isInsertion(changes[k]) && changes[k].text !== '') {
                break;
            }
        }
    }
    const k = changes.findIndex(
        (change) =>
            change.owner === author &&
            isInsertion(change) &&
            hasCode(change.text) &&
            !has(before.changes, change),
    );
    return k === -1 ? state : (besideBack(state, k) ?? takenBack(state, k));
}

/**
 * `state` with what someone else wrote in place of code that change `k` puts back
 * beside it told as added there. Null if there is none.
 */
function besideBack(state: State, k: number): State | null {
    const { changes, playing } = state;
    const back = changes[k];
    for (const other of [k - 1, k + 1]) {
        const theirs = changes.at(other);
        const was = theirs ? playing.slice(theirs.from, theirs.to) : '';
        const isAfter = other > k;
        const isBack = isAfter
            ? back.text.startsWith(was)
            : back.text.endsWith(was);
        if (
            other >= 0 &&
            theirs &&
            theirs.owner !== back.owner &&
            hasCode(was) &&
            hasCode(theirs.text) &&
            isBack &&
            (isAfter ? theirs.from === back.to : theirs.to === back.from)
        ) {
            const from = theirs.from + (isAfter ? was.length : 0);
            const { length } = back.text + theirs.text;
            const told = rebase(
                commit(state, (each) => each === back || each === theirs),
                [from, from + length - was.length],
                '',
                theirs.owner,
                isNone,
            );
            return told.playing === playing ? told : state;
        }
    }
    return null;
}

/**
 * `state` with what change `k` puts back of whoever it was taken from, also where
 * it was at the other end of code that was deleted then and is there again.
 */
function takenBack(state: State, k: number): State {
    const { changes, playing, taken } = state;
    const { owner, text } = changes[k];
    const { slots } = readPatch(playing).tree;
    const slotAt = (at: number) =>
        slots.find(({ span }) => span.start < at && at <= span.end);
    const isBeside = (one: number, other: number) =>
        slotAt(one) === slotAt(other) &&
        isWhole(playing.slice(Math.min(one, other), Math.max(one, other)));
    const ways = waysOf(playing, changes[k]);
    const was = taken.findLast(
        (each) =>
            each.owner !== owner &&
            isInsertion(each) &&
            entryIn(each.text) === entryIn(text) &&
            ways.some((way) => isBeside(way.from, each.from)),
    );
    return was ? heldBy(state, k, was.owner) : state;
}

/**
 * `state` with the entry that change `k` puts back where change `i` took it
 * away, if it reads as someone else had it.
 */
function withBack(state: State, i: number, k: number): State {
    const { changes, playing, taken } = state;
    const [gone, back] = [changes[i], changes[k]];
    const code = playing.slice(gone.from, gone.to);
    const first = gone.from + LEAD.exec(code)![0].length;
    const was = taken.findLast(
        (change) =>
            first <= change.from &&
            change.to <= first + entryIn(code).length &&
            entryIn(read(playing, [change], gone.from, gone.to)) ===
                entryIn(back.text),
    );
    if (!was) {
        return state;
    }
    const at = gone.from + LEAD.exec(back.text)![0].length;
    const end = at + entryIn(back.text).length;
    const value = at + was.from - first;
    const between = changes
        .slice(i + 1, k)
        .filter((change) => !isInsertion(change));
    // As if all of it played, and then as it was, from the end.
    const told: readonly Told[] = [
        [end, gone.from + back.text.length, TAIL.exec(code)![0], back.owner],
        [
            value,
            value + was.text.length,
            playing.slice(was.from, was.to),
            was.owner,
        ],
        [gone.from, at, LEAD.exec(code)![0], back.owner],
        ...between
            .toReversed()
            .map(
                ({ from, owner, to }) =>
                    [gone.to, gone.to, playing.slice(from, to), owner] as const,
            ),
    ];
    const next = told.reduce(
        (now: State, [from, to, text, owner]) =>
            text === now.playing.slice(from, to)
                ? now
                : rebase(now, [from, to], text, owner, isNone),
        commit(state, (change) =>
            [gone, back, ...between].some((each) => each === change),
        ),
    );
    const left = taken.filter((change) => !has(next.changes, change));
    return next.playing === playing && textOf(next) === textOf(state)
        ? { ...next, taken: left }
        : state;
}

/** What plays from one place to another as it was, and whose what it reads as is. */
type Told = readonly [from: number, to: number, text: string, owner: string];

/** `state` with change `k` `owner`'s, as if they had written it. */
export function heldBy(state: State, k: number, owner: string): State {
    const { changes, playing } = state;
    const { from, text, to } = changes[k];
    const landed = commit(state, (change) => change === changes[k]);
    const was = playing.slice(from, to);
    return rebase(landed, [from, from + text.length], was, owner, isNone);
}

const isNone = (_: Change) => false;
