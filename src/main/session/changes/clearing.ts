import type { Written } from './backlog';
import { withBreaks } from './crossing';
import { retell, type State, type TextEdit, textOf } from './changes';
import { readPatch } from './patches';
import { type Place, placesOf } from './places';
import { afterPlaying, beforePlaying, marksApart, withComma } from './parting';
import { deletedOff, slidApart, slidWith } from './sliding';
import { isSeparator, startsLine } from './telling';

/**
 * An edit, and the buffer it is to, told so that the edit is beside what others
 * added and not in it, wherever only separators are in the way. The text it
 * leaves is the same.
 */
export function clearOf(before: State, written: Written): Cleared {
    const { end, start, text } = written;
    const typed = beforePlaying(withBreaks(before), written);
    const told = afterPlaying(typed, written);
    const state = withComma(told, written);
    const live = textOf(state);
    const isLine = text === '' && live.slice(start, end).includes('\n');
    // A line deleted with the end of the one above, or with its own.
    const ways = [
        written,
        ...(isLine && live[start] === live[end]
            ? [{ ...written, end: end + 1, start: start + 1 }]
            : []),
        ...(isLine && start > 0 && live[start - 1] === live[end - 1]
            ? [{ ...written, end: end - 1, start: start - 1 }]
            : []),
    ].map((way) => {
        // What is clear of the edit can make room for what is not.
        const once = slidApart(emptied(parted(state, way), way), way);
        const apart = joinable(once, way);
        return { made: slidOff(apart, way), state: apart };
    });
    const blank = endsOwn(state, written) ? undefined : ways.find(isBlank);
    return blank ?? ways.find(isWhole) ?? marksApart(ways[0]);
}

/** An edit, and the buffer it is to. */
export interface Cleared {
    readonly made: Written;
    readonly state: State;
}

/** Whether an edit goes on deleting from code that its author deleted. */
const endsOwn = (
    { changes }: State,
    { author, end, start, text }: Written,
): boolean =>
    text === '' &&
    placesOf(changes).some(
        ({ change, start: at }) =>
            change.owner === author &&
            change.text === '' &&
            (at === start || at === end),
    );

/** Whether an edit only deletes blank lines that have never played. */
const isBlank = ({ made, state }: Cleared): boolean =>
    made.text === '' &&
    placesOf(state.changes).some(
        ({ change, end, start }) =>
            /^\n+$/.test(change.text) &&
            change.from === change.to &&
            start === made.start &&
            end === made.end,
    );

/** Whether an edit takes none of the additions that it is in only part of. */
const isWhole = ({ made, state }: Cleared): boolean =>
    placesOf(state.changes).every(
        ({ end, start }) =>
            end <= made.start ||
            made.end <= start ||
            (made.start <= start && end <= made.end),
    );

/**
 * What others deleted where the edit is, with whole statements told apart from
 * the code beside them.
 */
function parted(state: State, made: Written): State {
    const { changes, playing } = state;
    const lines = readPatch(playing).tree.slots.map(
        ({ sourceText, span: { start } }) => ({
            from: start,
            to: start + sourceText.trimEnd().length,
        }),
    );
    return placesOf(changes).reduceRight((next, { change, end, start }, k) => {
        const { from, owner, text, to } = change;
        const isHere = made.start <= end && start <= made.end;
        const whole = lines.filter(
            (line) => from <= line.from && line.to <= to,
        );
        if (owner === made.author || text !== '' || !isHere || !whole[0]) {
            return next;
        }
        const [first, last] = [whole[0].from, whole.at(-1)!.to];
        const isBelow = from < first && playing[first - 1] === '\n';
        const cuts = isBelow
            ? [from, first - 1, last, to]
            : [from, first, Math.min(last + 1, to), to];
        const told = cuts
            .slice(1)
            .map((at, i) => ({ from: cuts[i], owner, text, to: at }))
            .filter((each) => each.from < each.to);
        return retell(next, [k, k + 1], [from, to], told);
    }, state);
}

/**
 * A line that others emptied where the edit is, told as one they deleted and a
 * blank one, which the edit can write on or delete.
 */
function emptied(state: State, made: Written): State {
    const { changes, playing } = state;
    const { author, end, start, text } = made;
    const live = textOf(state);
    const gone = live.slice(start, end);
    const isOnLine =
        text.trim() === ''
            ? (gone === '' && !text.includes('\n')) ||
              (gone === '\n' && text === '')
            : gone === '' || gone.startsWith('\n') !== gone.endsWith('\n');
    const places = placesOf(changes);
    const k = places.findIndex(
        ({ change, start: at }) =>
            (at === start || at === end) &&
            change.owner !== author &&
            change.text === '' &&
            change.from < change.to &&
            isLine(playing, change.from, change.to) &&
            isLine(live, at, at),
    );
    // Code put on a line that its author left blank goes in what they wrote.
    const isOnOwn = places.some(
        ({ change, end: at }, i) =>
            change.owner === author && at === start && startsLine(state, i),
    );
    if (!isOnLine || k === -1 || isOnOwn || endsOwn(state, made)) {
        return state;
    }
    const { from, owner, to } = changes[k];
    const tell = (first: number, last: number, room: State) => {
        const told = [
            { from: first, owner, text: '', to: last },
            { from: last, owner, text: '\n', to: last },
        ];
        const next =
            first >= 0 && last <= playing.length
                ? retell(room, [k, k + 1], [first, last], told)
                : room;
        return next === room ? null : next;
    };
    // What is deleted beside it can hold the line break that this needs.
    const roomAt = (n: number, by: number) =>
        changes[n] ? slidWith(state, n, by) : state;
    const isAbove = start < end && places[k].start === end;
    const sides: [number, number, State][] = [
        [from, to + 1, roomAt(k + 1, 1)],
        [from - 1, to, roomAt(k - 1, -1)],
    ];
    const ways = isAbove ? sides.toReversed() : sides;
    return (
        ways.map(([first, last]) => tell(first, last, state)).find(Boolean) ??
        ways.map((way) => tell(...way)).find(Boolean) ??
        state
    );
}

/** Whether a stretch of a text is all of a line, or of several. */
const isLine = (text: string, start: number, end: number) =>
    (start === 0 || text[start - 1] === '\n') &&
    (end === text.length || text[end] === '\n');

/**
 * What others deleted between an edit that deletes a separator and its author's
 * own change, told on the other side of the edit.
 */
function joinable(state: State, { author, end, start, text }: Written): State {
    const { changes } = state;
    const gone = textOf(state).slice(start, end);
    if (text !== '' || gone === '' || !isSeparator(gone)) {
        return state;
    }
    const isOwn = (k: number, at: number) =>
        changes[k]?.owner === author &&
        (changes[k].from === at || changes[k].to === at);
    return placesOf(changes).reduce((next, { change, ...place }, k) => {
        const { from, owner, to } = change;
        if (owner === author || change.text !== '') {
            return next;
        }
        return place.start === end && isOwn(k + 1, to)
            ? deletedOff(next, k, -gone.length)
            : place.start === start && isOwn(k - 1, from)
              ? deletedOff(next, k, gone.length)
              : next;
    }, state);
}

/**
 * An edit that also takes the edge of what others added, told without it. Below
 * `bass`, with `\nlead` added, `bass\n` is deleted as `\nbass`.
 */
function slidOff(state: State, made: Written): Written {
    const live = textOf(state);
    const { end, start, text } = made;
    // What the edit replaces whole is in it however it is told, but for lines
    // that others deleted.
    const isWithin = ({ change, ...place }: Place) =>
        start <= place.start &&
        place.end <= end &&
        start < place.end &&
        place.start < end &&
        (change.text !== '' ||
            !state.playing.slice(change.from, change.to).includes('\n'));
    const theirs = placesOf(state.changes).filter(
        (place) => place.change.owner !== made.author && !isWithin(place),
    );
    const isClear = (each: TextEdit) =>
        theirs.every(
            (place) => place.end <= each.start || each.end <= place.start,
        );
    if (isClear(made)) {
        return made;
    }
    for (const place of theirs) {
        const tail = live.slice(place.start, end);
        const head = live.slice(start, place.end);
        const [back, on] = [tail.length, head.length];
        const ways = [
            ...(isSeparator(tail) && text.endsWith(tail)
                ? [{ end: end - back, start, text: text.slice(0, -back) }]
                : []),
            ...(isSeparator(head) && text.startsWith(head)
                ? [{ end, start: start + on, text: text.slice(on) }]
                : []),
            ...(isSeparator(tail) &&
            live.slice(0, start).endsWith(tail) &&
            !text
                ? [{ end: end - back, start: start - back, text }]
                : []),
            ...(isSeparator(head) && live.startsWith(head, end) && !text
                ? [{ end: end + on, start: start + on, text }]
                : []),
        ];
        const way = ways.find((each) => each.start < each.end && isClear(each));
        if (way) {
            return { ...made, ...way };
        }
    }
    return made;
}
