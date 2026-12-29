import { type Hunk, hunksOf, type SourceSpan } from '@shoreline/lang';
import { cut, seamsOf } from './cutting';
import type { Patch } from './patches';
import { isRenamed } from './renaming';
import type { Unit, Units } from './units';
import {
    besideGone,
    commentApart,
    entriesApart,
    statementsApart,
} from './unmixing';

/** Where code is, and where it plays. */
type Place = Pick<Unit, 'now' | 'played'>;

/** How far changes can go before they meet others. */
export interface Limits {
    readonly least: number;
    readonly most: number;
}

interface Divider {
    /** A change told as one for each thing that differs in it. */
    readonly divide: (whole: Hunk, least: number) => Hunk[];
    /** Changes with the statements and entries they delete apart from those they add. */
    readonly unmix: (hunks: readonly Hunk[], limits: Limits) => Hunk[];
}

/** How much of the start and the end of two lines is the same. */
function alike(one: string, other: string): number {
    const most = Math.min(one.length, other.length);
    let first = 0;
    while (first < most && one[first] === other[first]) {
        first++;
    }
    let last = 0;
    while (last < most - first && one.at(-1 - last) === other.at(-1 - last)) {
        last++;
    }
    return first + last;
}

/** Code before or after punctuation that plays already, as only that code. */
export function plainly(hunk: Hunk, playing: string, source: string): Hunk {
    const { a, b, from, to } = hunk;
    const was = playing.slice(from, to);
    const text = source.slice(a, b);
    if (from === to || /[\w$]/.test(was) || text.length < was.length) {
        return hunk;
    }
    return text.startsWith(was)
        ? { a: a + was.length, b, from: to, to }
        : text.endsWith(was)
          ? { a, b: b - was.length, from, to: from }
          : hunk;
}

/** A change as what it does to each of `kept`, and to what is between them. */
function splitBy(kept: readonly Hunk[], whole: Hunk): Hunk[] {
    const pieces: Hunk[] = [];
    let { a, from } = whole;
    for (const each of kept) {
        const part = {
            a: Math.max(a, each.a),
            b: Math.min(whole.b, each.b),
            from: Math.max(from, each.from),
            to: Math.min(whole.to, each.to),
        };
        const hasNone = part.a === part.b;
        const hadNone = part.from === part.to;
        // One that is moved is all new in one change and all gone in another.
        const isNew = part.a === each.a && part.b === each.b && hadNone;
        const isGone =
            part.from === each.from && part.to === each.to && hasNone;
        if (part.a <= part.b && part.from <= part.to && !isNew && !isGone) {
            pieces.push({ a, b: part.a, from, to: part.from }, part);
            a = part.b;
            from = part.to;
        }
    }
    return [...pieces, { ...whole, a, from }];
}

/**
 * A change divided into what differs in it: statement by statement, and each by
 * line and token, with every new statement and module apart. `least` is where
 * what comes before the change ends in the playing text.
 */
export function dividerOf(
    playing: string,
    now: Patch,
    {
        added,
        addedComments,
        gone,
        goneComments,
        kept,
        keptEntries,
        respaced,
        units,
    }: Units,
): Divider {
    const { source } = now;
    // One that plays elsewhere is not new here, and is an entry all the same.
    const seams = [
        ...seamsOf(now, units),
        ...keptEntries.map(({ a }) => ({
            end: source.slice(0, a).replace(/[\s,]+$/, '').length,
            start: a,
        })),
    ];
    const news = seams.filter(({ start }) =>
        units.some((unit) => unit.now?.start === start && !unit.played),
    );
    const goneEntries = units.flatMap(({ isEntry, now: is, played }) =>
        isEntry && played && !is ? [played] : [],
    );
    const isIn = (spans: readonly SourceSpan[], from: number, to: number) =>
        spans.some(({ end, start }) => from <= start && end <= to);
    // What is gone from statements that are still there, as a method is.
    const goneParts = units.flatMap(({ now: is, played }) =>
        played && !is && !isIn(gone, played.start, played.end) ? [played] : [],
    );
    const isMixed = (
        { a, b, from, to }: Hunk,
        ofNow: readonly SourceSpan[],
        ofPlaying: readonly SourceSpan[],
    ) => isIn(ofNow, a, b) && isIn(ofPlaying, from, to);
    // An entry that was put past what someone else wrote is a new one there.
    const hasMixedEntries = ({ a, b, from, to }: Hunk) => {
        const isNow = ({ now: is }: Place) => is !== null && isIn([is], a, b);
        const wasIn = ({ played }: Place) =>
            played !== null && isIn([played], from, to);
        const ofEither = [
            ...units.filter(
                ({ isEntry, now: is, played }) => isEntry || (is && played),
            ),
            ...keptEntries.map(
                ({ a: start, b: end, from: was, to: until }) => ({
                    now: { end, start },
                    played: { end: until, start: was },
                }),
            ),
        ];
        return (
            ofEither.some((unit) => isNow(unit) && !wasIn(unit)) &&
            ofEither.some((unit) => wasIn(unit) && !isNow(unit))
        );
    };
    // A comment has nothing in common with a statement.
    const isComment = (hunk: Hunk) =>
        isMixed(hunk, addedComments, gone) ||
        isMixed(hunk, added, goneComments);
    // What broken code was before cannot be told, so it stays one change, and a
    // new entry has nothing in common with one that is gone.
    const told = (whole: Hunk): Hunk[] =>
        now.broken.some(
            ({ end, start }) => start <= whole.b && whole.a <= end,
        ) ||
        isComment(whole) ||
        hasMixedEntries(whole)
            ? [whole]
            : (commentApart(playing, source, whole, now.tree.parsed.comments) ??
              hunksOf(playing, whole, source));
    // What is new goes after the code that plays, so what plays after all of it
    // is left out.
    const upToNew = (whole: Hunk): Hunk => {
        const ends = units.flatMap(({ now: part, played }) =>
            part && !played && whole.a < part.start && part.end < whole.b
                ? [part.end]
                : [],
        );
        const rest =
            ends.length > 0
                ? source
                      .slice(Math.max(...ends), whole.b)
                      .replace(/^[\s,]+/, '')
                : '';
        return playing.slice(whole.from, whole.to).endsWith(rest)
            ? { ...whole, b: whole.b - rest.length, to: whole.to - rest.length }
            : whole;
    };
    // Lines added above a line, with the newline before them for the one after.
    const up = (each: Hunk, least: number): Hunk =>
        each.from === each.to &&
        each.from > least &&
        playing[each.from - 1] === '\n' &&
        source[each.b - 1] === '\n'
            ? {
                  a: each.a - 1,
                  b: each.b - 1,
                  from: each.from - 1,
                  to: each.to - 1,
              }
            : each;
    // The last line goes with the newline before it, so lines written above it
    // hold the one before them and leave it that.
    const raised = (each: Hunk, least: number): Hunk =>
        each.from > playing.lastIndexOf('\n') ? up(each, least) : each;
    // The line above keeps the end that it has in both.
    const lowered = (each: Hunk): Hunk =>
        each.a < each.b &&
        each.from < each.to &&
        source[each.a] === '\n' &&
        playing[each.from] === '\n'
            ? { ...each, a: each.a + 1, from: each.from + 1 }
            : each;
    // Lines written above the line that code was replaced in, or below it: that
    // is the one that is mostly as it was, or else the last.
    const above = (each: Hunk): Hunk[] => {
        const isOnLine =
            each.from < each.to &&
            /(^|\n)$/.test(playing.slice(0, each.from)) &&
            !playing.slice(each.from, each.to).includes('\n');
        const isToEnd = /^(\n|$)/.test(playing.slice(each.to));
        const isBelow = source[each.a] === '\n' && isToEnd;
        if (isOnLine && isBelow) {
            return [
                { ...each, b: each.a },
                { ...each, from: each.to },
            ];
        }
        const lines = source.slice(each.a, each.b).split('\n');
        if (!isOnLine || lines.length < 2) {
            return [each];
        }
        const was = playing.slice(each.from, each.to);
        const likeness = lines.map((line) => alike(line, was));
        const most = Math.max(...likeness);
        const k =
            isToEnd && most > was.length / 2
                ? likeness.lastIndexOf(most)
                : lines.length - 1;
        const at = lines
            .slice(0, k)
            .reduce((sum, { length }) => sum + length + 1, each.a);
        const end = at + lines[k].length;
        return [
            { ...each, b: at, to: each.from },
            { ...each, a: at, b: end },
            { ...each, a: end, from: each.to },
        ].filter((part) => part.a < part.b || part.from < part.to);
    };
    // One line where several were is the one most like it. The others are gone,
    // the last of them with their code only where each left a blank line.
    const nearest = (each: Hunk): Hunk[] => {
        const { a, b, from, to } = each;
        const text = source.slice(a, b).replace(/\n+$/, '');
        const lines = playing.slice(from, to).split('\n');
        const left = lines.length - (b - a - text.length);
        const isOne = text !== '' && !text.includes('\n') && lines.at(-1);
        if (!isOne || left < 1 || lines.length < 2 || !isIn(gone, from, to)) {
            return [each];
        }
        const startOf = (n: number) =>
            lines.slice(0, n).reduce((at, { length }) => at + length + 1, from);
        const stopOf = (n: number) => startOf(n) + lines[n].length;
        const likeness = lines.slice(0, left).map((line) => alike(line, text));
        const k = likeness.indexOf(Math.max(...likeness));
        const end = a + text.length;
        return [
            { a, b: a, from, to: startOf(k) },
            { a, b: end, from: startOf(k), to: stopOf(k) },
            { a: end, b: end, from: stopOf(k), to: stopOf(left - 1) },
            ...lines.slice(left).map((_, i) => ({
                a: end + i + 1,
                b: end + i + 1,
                from: startOf(left + i),
                to: stopOf(left + i),
            })),
        ].filter((part) => part.a < part.b || part.from < part.to);
    };
    // Lines that changed, apart from what was typed on the lines beside them.
    const lined = (each: Hunk): Hunk[] => {
        const { a, b, from, to } = each;
        const was = playing.slice(from, to);
        const text = source.slice(a, b);
        const first = was.startsWith('\n') ? /^.*/.exec(text)![0].length : 0;
        const last = was.endsWith('\n')
            ? /.*$/.exec(text.slice(first))![0].length
            : 0;
        return [
            { a, b: a + first, from, to: from },
            lowered({ a: a + first, b: b - last, from, to }),
            { a: b - last, b, from: to, to },
        ].filter((part) => part.a < part.b || part.from < part.to);
    };
    const partsOf = (whole: Hunk, least: number): Hunk[] =>
        splitBy(keptEntries, whole)
            .map((each) => plainly(lowered(each), playing, source))
            .filter((each) => each.a < each.b || each.from < each.to)
            .flatMap(lined)
            .flatMap(above)
            .flatMap(nearest)
            .map((each, i, all) => raised(each, i > 0 ? all[i - 1].to : least))
            .flatMap((each) => cut(playing, upToNew(each), news, source))
            // What is left of one without its new code can be one line too.
            .flatMap(nearest)
            .flatMap(told)
            .flatMap((each) => cut(playing, each, seams, source));
    const isRespaced = (each: Hunk) =>
        respaced.some(
            ({ a, b, from, to }) =>
                a <= each.a &&
                each.b <= b &&
                from <= each.from &&
                each.to <= to,
        );
    const divide = (whole: Hunk, least: number) =>
        splitBy(kept, whole).flatMap((each) =>
            isRespaced(each)
                ? hunksOf(playing, each, source)
                : partsOf(each, least),
        );
    // Statements that are gone where a new one is, and the new ones below that,
    // as one, if a line break beside them can tell the two apart. What is only
    // renamed is in its place.
    const swapped = (
        hunks: readonly Hunk[],
        { least, most }: Limits,
    ): Hunk[] => {
        const out: Hunk[] = [];
        for (let i = 0; i < hunks.length; i++) {
            const first = hunks[i];
            const isAfterBreak =
                playing[first.from - 1] === '\n' &&
                first.from > (out.at(-1)?.to ?? least);
            let last = i;
            for (let j = i + 1; j < hunks.length; j++) {
                const { a, b, from, to } = hunks[j];
                if (a !== hunks[j - 1].b || from !== hunks[j - 1].to) {
                    break;
                }
                const isGone =
                    a === b && playing[from] === '\n' && isIn(gone, from, to);
                const isNew =
                    from === to &&
                    source[a] === '\n' &&
                    isIn(added, a, b) &&
                    !isRenamed(
                        playing.slice(first.from, from),
                        source.slice(first.a, first.b),
                    );
                const isBeforeBreak =
                    playing[to] === '\n' && to < (hunks[j + 1]?.from ?? most);
                if ((isGone || isNew) && (isAfterBreak || isBeforeBreak)) {
                    last = j;
                }
            }
            const isOne = isMixed(first, added, gone);
            const { b, to } = hunks[isOne ? last : i];
            out.push({ ...first, b, to });
            i = isOne ? last : i;
        }
        return out;
    };
    const unmix = (all: readonly Hunk[], { least, most }: Limits) => {
        const hunks = swapped(all, { least, most });
        const out: Hunk[] = [];
        hunks.forEach((hunk, i) => {
            // A new statement goes after what is gone from the one before it.
            const isAfter = isMixed(hunk, added, goneParts);
            const isStatement =
                isAfter || isMixed(hunk, added, gone) || isComment(hunk);
            if (!isStatement && !hasMixedEntries(hunk)) {
                out.push(...besideGone(playing, source, hunk, goneEntries));
                return;
            }
            const partsAfter = (prior: Hunk | undefined) => {
                const limits = {
                    least: prior?.to ?? least,
                    most: hunks[i + 1]?.from ?? most,
                };
                return isStatement
                    ? statementsApart(playing, source, hunk, limits, isAfter)
                    : entriesApart(playing, source, hunk, limits);
            };
            const prior = out.at(-1);
            let parts = partsAfter(prior);
            if (prior && !parts) {
                // What is added above can leave it the newline between them.
                const higher = up(prior, out.at(-2)?.to ?? least);
                parts = partsAfter(higher);
                out[out.length - 1] = parts ? higher : prior;
            }
            out.push(
                ...(parts?.flatMap((each) =>
                    cut(playing, each, seams, source),
                ) ?? [hunk]),
            );
        });
        return out;
    };
    return { divide, unmix };
}
