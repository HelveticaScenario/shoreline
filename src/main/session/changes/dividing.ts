import { type Hunk, hunksOf, type SourceSpan } from '@shoreline/lang';
import type { Patch } from './patches';
import { isSeparator } from './telling';
import type { Unit, Units } from './units';

/** Where one piece of code ends and the next one starts. */
interface Seam {
    readonly end: number;
    readonly start: number;
}

/** How far changes can go before they meet others. */
export interface Limits {
    readonly least: number;
    readonly most: number;
}

interface Divider {
    /** A change told as one for each thing that differs in it. */
    readonly divide: (whole: Hunk, least: number) => Hunk[];
    /** Changes with the statements they delete apart from those they add. */
    readonly unmix: (hunks: readonly Hunk[], limits: Limits) => Hunk[];
}

/** Where a statement, or a new module or param, meets the code before it. */
function seamsOf({ source, tree }: Patch, units: readonly Unit[]): Seam[] {
    const comments = tree.parsed.comments.filter(({ start }, i, all) =>
        tree.slots.some(
            ({ span }) =>
                span.end <= start && (all[i - 1]?.start ?? 0) <= span.start,
        ),
    );
    const parts = units.flatMap(({ now, played }) =>
        now && !played ? [now.start] : [],
    );
    return [
        ...tree.slots.slice(1).map(({ span }, i) => ({
            end: endOf(source, tree.slots[i].span.end),
            start: span.start,
        })),
        ...comments.map(({ start }) => ({ end: endOf(source, start), start })),
        ...parts.map((start) => ({
            end: source.slice(0, start).replace(/[\s,]+$/, '').length,
            start,
        })),
    ];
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

/** Where the code before `at` ends, less the space after it. */
const endOf = (source: string, at: number) =>
    source.slice(0, at).trimEnd().length;

/**
 * New code cut at the seams in it. The space or comma between two pieces goes
 * with the one it was written with: the later one if the code starts with one,
 * unless it is whole lines written above a line. Blank lines around it are a piece of
 * their own, for whoever writes on them.
 */
function cut(
    playing: string,
    hunk: Hunk,
    seams: readonly Seam[],
    source: string,
): Hunk[] {
    const { a, b, from, to } = hunk;
    const text = source.slice(a, b);
    const was = playing.slice(from, to);
    const isAtLine = from === to && /^$|\n$/.test(playing.slice(0, from));
    const isLines = isAtLine && /\n$/.test(text);
    const isApartFirst = !isLines && /^[\s,]/.test(text);
    // Lines written below a line start with the break after it.
    const isAtEnd = !/\n$/.test(text) && /^(\n|$)/.test(playing.slice(to));
    // A line added where code was deleted is not what replaced that code.
    const isLineFirst = from < to && /^[ \t]*\n/.test(text);
    const places = seams
        .filter(({ start }) => a < start && start < b)
        .map(({ end, start }) =>
            isApartFirst ||
            (isAtEnd && source.slice(Math.max(a, end), start).includes('\n'))
                ? Math.max(a, end)
                : start,
        )
        .filter((at) => isLineFirst || !isSeparator(source.slice(a, at)));
    const isBlank = text.trim() === '';
    const above = isLines ? /^\s*\n/ : /^\s*\n(?=[ \t]*\n)/;
    // Where lines end in a break of their own, blank ones come after that.
    const isEnded = isLines || was.endsWith('\n');
    const below = isEnded ? /(?<=\n)\s*\n$/ : /\n\s*$/;
    const lead = isBlank ? '' : (above.exec(text)?.[0] ?? '');
    const tail = isBlank ? '' : (below.exec(text)?.[0] ?? '');
    // What comes before a line and what is added to the line are two things.
    const isOnLine = isAtLine && /^.*\S/.test(playing.slice(to));
    const lines = isOnLine
        ? (/^[^]*\S[^]*\n(?=.*\S.*$)/.exec(text)?.[0] ?? '')
        : '';
    const cuts = [
        ...new Set([
            ...places,
            ...(lines ? [a + lines.length] : []),
            // Those that play already were not added.
            ...(was.startsWith(lead) ? [] : [a + lead.length]),
            ...(tail === '' || was.endsWith(isEnded ? `\n${tail}` : tail)
                ? []
                : [b - tail.length]),
        ]),
    ].sort((x, y) => x - y);
    return [...cuts, b].map((end, i) => ({
        a: i === 0 ? a : cuts[i - 1],
        b: end,
        from: i === 0 ? from : to,
        to,
    }));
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

/**
 * A change divided into what differs in it: statement by statement, and each by
 * line and token, with every new statement and module apart. `least` is where
 * what comes before the change ends in the playing text.
 */
export function dividerOf(
    playing: string,
    now: Patch,
    { added, addedComments, gone, goneComments, kept, units }: Units,
): Divider {
    const { source } = now;
    const seams = seamsOf(now, units);
    const news = seams.filter(({ start }) =>
        units.some((unit) => unit.now?.start === start && !unit.played),
    );
    const isIn = (spans: readonly SourceSpan[], from: number, to: number) =>
        spans.some(({ end, start }) => from <= start && end <= to);
    const isMixed = (
        { a, b, from, to }: Hunk,
        ofNow: readonly SourceSpan[],
        ofPlaying: readonly SourceSpan[],
    ) => isIn(ofNow, a, b) && isIn(ofPlaying, from, to);
    // A comment has nothing in common with a statement.
    const isComment = (hunk: Hunk) =>
        isMixed(hunk, addedComments, gone) ||
        isMixed(hunk, added, goneComments);
    // What broken code was before cannot be told, so it stays one change.
    const told = (whole: Hunk): Hunk[] =>
        now.broken.some(
            ({ end, start }) => start <= whole.b && whole.a <= end,
        ) || isComment(whole)
            ? [whole]
            : hunksOf(playing, whole, source);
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
    // Lines written above the line that code was replaced in, or below it.
    const above = (each: Hunk): Hunk[] => {
        const isOnLine =
            each.from < each.to &&
            /(^|\n)$/.test(playing.slice(0, each.from)) &&
            !playing.slice(each.from, each.to).includes('\n');
        const at = source.lastIndexOf('\n', each.b - 1) + 1;
        const isBelow =
            source[each.a] === '\n' && /^(\n|$)/.test(playing.slice(each.to));
        if (isOnLine && isBelow) {
            return [
                { ...each, b: each.a },
                { ...each, from: each.to },
            ];
        }
        return isOnLine && each.a < at
            ? [
                  { ...each, b: at, to: each.from },
                  { ...each, a: at },
              ]
            : [each];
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
    const divide = (whole: Hunk, least: number) => {
        const pieces: Hunk[] = [];
        let { a, from } = whole;
        for (const each of kept) {
            const statement = {
                a: Math.max(a, each.a),
                b: Math.min(whole.b, each.b),
                from: Math.max(from, each.from),
                to: Math.min(whole.to, each.to),
            };
            if (statement.a <= statement.b && statement.from <= statement.to) {
                pieces.push(
                    { a, b: statement.a, from, to: statement.from },
                    statement,
                );
                a = statement.b;
                from = statement.to;
            }
        }
        return [...pieces, { ...whole, a, from }]
            .map((each) => plainly(lowered(each), playing, source))
            .filter((each) => each.a < each.b || each.from < each.to)
            .flatMap(lined)
            .flatMap(above)
            .flatMap(nearest)
            .map((each, i, all) => raised(each, i > 0 ? all[i - 1].to : least))
            .flatMap((each) => cut(playing, upToNew(each), news, source))
            .flatMap(told)
            .flatMap((each) => cut(playing, each, seams, source));
    };
    const unmix = (hunks: readonly Hunk[], { least, most }: Limits) => {
        const out: Hunk[] = [];
        hunks.forEach((hunk, i) => {
            if (!isMixed(hunk, added, gone) && !isComment(hunk)) {
                out.push(hunk);
                return;
            }
            const partsAfter = (prior: Hunk | undefined) =>
                partsOf(playing, source, hunk, {
                    least: prior?.to ?? least,
                    most: hunks[i + 1]?.from ?? most,
                });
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

/**
 * Statements written where others were deleted, as an addition and a deletion
 * that each leave every statement on a line of its own, or null if none do.
 */
function partsOf(
    playing: string,
    source: string,
    hunk: Hunk,
    { least, most }: Limits,
): Hunk[] | null {
    const { a, b, from, to } = hunk;
    const wider = [
        hunk,
        ...(to < most && playing[to] === '\n'
            ? [{ ...hunk, b: b + 1, to: to + 1 }]
            : []),
        ...(from > least && playing[from - 1] === '\n'
            ? [{ ...hunk, a: a - 1, from: from - 1 }]
            : []),
    ];
    for (const each of wider) {
        const text = source.slice(each.a, each.b);
        const was = playing.slice(each.from, each.to);
        if (text.endsWith('\n') || was.startsWith('\n')) {
            return [
                { ...each, to: each.from },
                { ...each, a: each.b },
            ];
        }
        if (was.endsWith('\n') || text.startsWith('\n')) {
            return [
                { ...each, b: each.a },
                { ...each, from: each.to },
            ];
        }
    }
    return null;
}
