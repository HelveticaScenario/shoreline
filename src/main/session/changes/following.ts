import {
    diffEdits,
    growth,
    offsetAfter,
    type SourceEdit,
    type SourceSpan,
} from '@shoreline/lang';
import { type State, textOf } from './changes';
import {
    compactOf,
    finderIn,
    hasCode,
    isOtherOption,
    isSame,
    isValue,
} from './finding';
import {
    type Followed,
    type Gone,
    goneFrom,
    type Item,
    itemsIn,
    type Tracked,
} from './items';
import { unsharedIn } from './merging';
import { codeAt, codeStart, liveSpan, placesOf, wholeAt } from './places';

type Key = Pick<Followed, 'from' | 'kind' | 'to'>;

/** Which item that plays something is about. */
export const keyOf = ({ from, kind, to }: Key): string =>
    `${kind} ${from} ${to}`;

/** What `followed` has of an item that is gone. */
export function followedIn(
    followed: readonly Followed[],
): (gone: Pick<Gone, 'item'>) => Followed | undefined {
    const all = new Map(followed.map((each) => [keyOf(each), each]));
    return ({ item: { end: to, kind, start: from } }) =>
        all.get(keyOf({ from, kind, to }));
}

/**
 * An edit that only adds or deletes text in a line, told from the start or up to
 * the end of an item where its text can be there as well: of
 * `[$saw(1), $sine(2)]` it deletes `$saw(1), ` and not `aw(1), $s`.
 */
export function atItems(source: string, edit: SourceEdit): SourceEdit {
    const { end, start, text } = edit;
    const code = text + source.slice(start, end);
    const isPlain = text === '' || start === end;
    if (code.length < 2 || !isPlain || code.includes('\n')) {
        return edit;
    }
    const isAdded = text !== '';
    const items = itemsIn(source);
    const isAtItem = (by: number) =>
        items.some(
            (item) => item.start === start + by || item.end === end + by,
        );
    const { length } = code;
    // The text with the code in it that comes or goes.
    const all = source.slice(0, start) + code + source.slice(end);
    const canGo = (by: number) =>
        by < 0
            ? all[start + by] === all[start + by + length]
            : all[start + by - 1] === all[start + by - 1 + length];
    for (const step of [-1, 1]) {
        let by = 0;
        while (!isAtItem(by) && all[start + by + step] && canGo(by + step)) {
            by += step;
        }
        if (isAtItem(by)) {
            const at = start + by;
            return {
                end: end + by,
                start: at,
                text: isAdded ? all.slice(at, at + length) : '',
            };
        }
    }
    return edit;
}

/** Where some code is once `edit` is made, or null if that deletes it. */
function placeAfter(
    { end, start }: SourceSpan,
    edit: SourceEdit,
): SourceSpan | null {
    const by = growth(edit);
    const written = edit.start + edit.text.length;
    if (edit.end <= start) {
        return { end: end + by, start: start + by };
    }
    if (end <= edit.start) {
        return { end, start };
    }
    if (edit.start === start && edit.end === end) {
        return start < written ? { end: written, start } : null;
    }
    if (edit.start <= start && end <= edit.end) {
        return null;
    }
    // What is written over its start or its end and beyond is none of it.
    const last = edit.end === end ? written : edit.start;
    return {
        end: edit.end < end ? end + by : last,
        start: edit.start < start ? written : start,
    };
}

/** `at` with what `edit` wrote right after it, as far as that is in its item. */
function grown(
    text: string,
    kind: Item['kind'],
    at: SourceSpan,
    edit: SourceEdit,
): SourceSpan {
    if (edit.text === '' || edit.start !== at.end) {
        return at;
    }
    const first = codeStart(text, at);
    const item = itemsIn(text).findLast(
        (each) =>
            each.kind === kind &&
            each.start <= first &&
            first < each.end &&
            /^[^()[\]{},\n]*$/.test(text.slice(each.start, first)),
    );
    const written = edit.start + edit.text.length;
    return { ...at, end: Math.min(written, Math.max(item?.end ?? 0, at.end)) };
}

/** `at` without the lines, such as a comment, and entries written before it. */
function lessAdded(
    text: string,
    kind: Item['kind'],
    at: SourceSpan,
    edit: SourceEdit,
): SourceSpan {
    const written = edit.start + edit.text.length;
    const isBefore = edit.start === at.start || text.startsWith('//', at.start);
    if (!isBefore || at.end <= written) {
        return at;
    }
    const item = itemsIn(text).find(
        (each) =>
            each.kind === kind &&
            at.start <= each.head.start &&
            each.head.start < written &&
            at.end <= each.end,
    );
    return { ...at, start: item?.head.start ?? at.start };
}

/** What comes between two items of a kind. */
const APART = { entry: ',', statement: '\n' };

/**
 * `at` up to a comma or a line break that was written in it, after which another
 * entry or statement goes on.
 */
function upToNext(
    text: string,
    kind: Item['kind'],
    at: SourceSpan,
    edit: SourceEdit,
): SourceSpan {
    if (kind === 'method' || !edit.text.includes(APART[kind])) {
        return at;
    }
    const item = itemsIn(text).find(
        (each) => each.kind === kind && each.head.start === at.start,
    );
    const isIn = item && edit.start < at.end && item.end <= edit.start;
    return isIn ? { ...at, end: item.end } : at;
}

/** Whether edits delete one key, so an item is still what it was before those. */
const isBackspace = (edits: readonly SourceEdit[]): boolean =>
    edits.every(({ end, start, text }) => text === '' && end - start === 1);

/** Whether a statement that is the same as `was` starts at a place of a text. */
function isSameAt(was: Item, text: string, at: SourceSpan): boolean {
    const { start } = wholeAt(text, was.kind, at);
    return itemsIn(text).some(
        (item) =>
            item.kind === was.kind && item.start === start && isSame(was, item),
    );
}

/** Tells where what an edit by `author` left of an item is. */
function followerIn(
    before: Tracked,
    edits: readonly SourceEdit[],
    author: string,
    after: State,
): (gone: Gone) => Followed {
    const [text, next] = [before, after].map(textOf);
    const places = placesOf(before.changes);
    const wasGone = new Set(
        goneFrom(before).map(({ item: { end: to, kind, start: from } }) =>
            keyOf({ from, kind, to }),
        ),
    );
    const isPlaying = before.playing === after.playing;
    const known = isPlaying
        ? before
        : followedOn(before, before, diffEdits(before.playing, after.playing));
    const priorOf = followedIn(known.followed);
    const isKey = isBackspace(edits);
    const placeOf = (kind: Item['kind'], was: SourceSpan) =>
        edits.reduceRight<SourceSpan | null>((span, edit) => {
            const at = span && placeAfter(span, edit);
            if (!at || edits.length > 1) {
                return at;
            }
            // Lines below one that was cut are not what is left of it.
            return /^\s*\n/.test(next.slice(at.start, at.end))
                ? null
                : upToNext(
                      next,
                      kind,
                      grown(next, kind, lessAdded(next, kind, at, edit), edit),
                      edit,
                  );
        }, was);
    return (gone) => {
        const { change, item } = gone;
        const { end: to, head, kind, start: from } = item;
        // Someone can add a method between the dot of another and its name.
        const core = { end: to, start: head.start };
        const prior = priorOf(gone);
        const first = prior ?? {
            at:
                isPlaying && !wasGone.has(keyOf({ from, kind, to }))
                    ? liveSpan(places, core)
                    : null,
            by: null,
            code: item.code,
            from,
            kind,
            to,
        };
        const { at: was } = first;
        if (was === null) {
            return first;
        }
        const own = liveSpan(places, core);
        const isMoved = was.end <= own.start || own.end <= was.start;
        const at = placeOf(kind, was);
        const had =
            prior?.code ?? (isKey ? item.code : codeAt(text, kind, was));
        const code = at && !isKey ? codeAt(next, kind, at) : had;
        // A statement written over another one is a new one, and so is an option
        // by another name and a value that who moved it writes over.
        const isOther =
            kind === 'statement'
                ? at !== null &&
                  !prior &&
                  edits.some(
                      ({ end, start }) =>
                          start === was.start && end === was.end,
                  ) &&
                  !isSameAt(item, next, at)
                : isOtherOption(item, code) ||
                  (isValue(item) &&
                      change.owner === author &&
                      !hasCode(change.text) &&
                      compactOf(code) !== compactOf(had));
        return at === null || isOther
            ? {
                  ...first,
                  at: null,
                  by: isMoved && !isOther ? author : null,
                  code: had,
              }
            : { ...first, at, code };
    };
}

/**
 * The items that play and are not where the changes that `edits` left have them:
 * of `a(b)` and a new `c(d)`, less `a(b`, they have `c(d` in place of that. All
 * that changed is in `span` of what plays. One that is deleted key by key is with
 * them, as what it was before that.
 */
function misplacedIn(
    before: Tracked,
    edits: readonly SourceEdit[],
    after: State,
    span: SourceSpan,
): Followed[] {
    const [was, text] = [before, after].map(textOf);
    const [places, news] = [before, after].map(({ changes }) =>
        placesOf(changes),
    );
    const priorOf = followedIn(before.followed);
    const isKey = isBackspace(edits);
    const priors = new Set(before.followed.map(({ from }) => from));
    const gone = new Set(goneFrom(after).map(({ item }) => item));
    return itemsIn(after.playing).flatMap((item) => {
        const { end: to, head, kind, start: from } = item;
        if ((to < span.start || span.end < from) && !priors.has(from)) {
            return [];
        }
        const core = { end: to, start: head.start };
        const prior = priorOf({ item });
        const had = liveSpan(places, core);
        const first = prior ? prior.at : had;
        // One that a control writes where it was gone comes from nowhere else.
        const isBack = !prior && had.start === had.end;
        const at = edits.reduceRight(
            (place, edit) => place && placeAfter(place, edit),
            first,
        );
        const told = liveSpan(news, core);
        const isInPlace = at?.start === told.start && at.end === told.end;
        const isCut =
            isKey &&
            first !== null &&
            edits.some(
                ({ end, start }) => start <= first.end && first.start <= end,
            );
        if (gone.has(item) || isBack || !at || (isInPlace && !isCut)) {
            return [];
        }
        const now = isCut ? codeAt(was, kind, first) : item.code;
        const code = isKey ? now : codeAt(text, kind, at);
        return [{ at, by: null, code: prior?.code ?? code, from, kind, to }];
    });
}

/**
 * `after`, which `edits` to `before` left, with where each item is that it takes
 * away. They are one edit by `author`, told apart where they are.
 */
export function follow(
    before: Tracked,
    edits: readonly SourceEdit[],
    author: string,
    after: State,
): Tracked {
    const { span } = unsharedIn(before.changes, after.changes);
    const isPlaying = before.playing === after.playing;
    if (isPlaying && !span) {
        return { ...after, followed: before.followed };
    }
    const all = goneFrom(after);
    const misplaced =
        isPlaying && span ? misplacedIn(before, edits, after, span) : [];
    if (all.length === 0) {
        return { ...after, followed: misplaced };
    }
    const isNew = edits.some(({ text }) => /\S/.test(text));
    const wasLost = new Set(
        before.followed.filter(({ at }) => at === null).map(keyOf),
    );
    const followed = all.map(followerIn(before, edits, author, after));
    const find = finderIn(after, all, followed);
    all.forEach(({ change, isInside }, i) => {
        const each = followed[i];
        const isSought =
            each.at === null &&
            (isNew || !wasLost.has(keyOf(each))) &&
            // What is in one that is gone goes with that.
            (!isInside || hasCode(change.text));
        followed[i] = { ...each, ...(isSought && find(i)) };
    });
    return { ...after, followed: [...followed, ...misplaced] };
}

/** `state` with what `was` followed, once what plays changed by `edits`. */
export const followedOn = <T extends State>(
    { followed }: Tracked,
    state: T,
    edits: readonly SourceEdit[],
): T & Tracked => ({
    ...state,
    followed: followed.flatMap((each) => {
        const from = offsetAfter(edits, each.from);
        const last = offsetAfter(edits, each.to - 1);
        return from === null || last === null
            ? []
            : [{ ...each, from, to: last + 1 }];
    }),
});
