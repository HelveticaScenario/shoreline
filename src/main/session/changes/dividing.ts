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
    const parts = units.flatMap(({ now, played }) =>
        now && !played ? [now.start] : [],
    );
    return [
        ...tree.slots.slice(1).map(({ span }, i) => ({
            end: endOf(source, tree.slots[i].span.end),
            start: span.start,
        })),
        ...parts.map((start) => ({
            end: source.slice(0, start).replace(/[\s,]+$/, '').length,
            start,
        })),
    ];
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
    // A line added where code was deleted is not what replaced that code.
    const isLineFirst = from < to && /^[ \t]*\n/.test(text);
    const places = seams
        .filter(({ start }) => a < start && start < b)
        .map(({ end, start }) => (isApartFirst ? Math.max(a, end) : start))
        .filter((at) => isLineFirst || !isSeparator(source.slice(a, at)));
    const isBlank = text.trim() === '';
    const [above, below] = isLines
        ? [/^\s*\n/, /(?<=\n)\s*\n$/]
        : [/^\s*\n(?=[ \t]*\n)/, /\n\s*$/];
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
            ...(was.endsWith(tail) ? [] : [b - tail.length]),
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
    { added, gone, kept, units }: Units,
): Divider {
    const { source } = now;
    const seams = seamsOf(now, units);
    const news = seams.filter(({ start }) =>
        units.some((unit) => unit.now?.start === start && !unit.played),
    );
    // What broken code was before cannot be told, so it stays one change.
    const told = (whole: Hunk): Hunk[] =>
        now.broken.some(({ end, start }) => start <= whole.b && whole.a <= end)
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
    // The last line goes with the newline before it, so lines written above it
    // hold the one before them and leave it that.
    const raised = (each: Hunk, least: number): Hunk =>
        each.from === each.to &&
        each.from > least &&
        each.from > playing.lastIndexOf('\n') &&
        playing[each.from - 1] === '\n' &&
        source[each.b - 1] === '\n'
            ? {
                  a: each.a - 1,
                  b: each.b - 1,
                  from: each.from - 1,
                  to: each.to - 1,
              }
            : each;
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
            .map((each) => plainly(each, playing, source))
            .filter((each) => each.a < each.b || each.from < each.to)
            .map((each, i, all) => raised(each, i > 0 ? all[i - 1].to : least))
            .flatMap((each) => cut(playing, upToNew(each), news, source))
            .flatMap(told)
            .flatMap((each) => cut(playing, each, seams, source));
    };
    const isIn = (spans: readonly SourceSpan[], from: number, to: number) =>
        spans.some(({ end, start }) => from <= start && end <= to);
    const unmix = (hunks: readonly Hunk[], { least, most }: Limits) =>
        hunks.flatMap((hunk, i) => {
            const isMixed =
                isIn(added, hunk.a, hunk.b) && isIn(gone, hunk.from, hunk.to);
            const parts = isMixed
                ? partsOf(playing, source, hunk, {
                      least: hunks[i - 1]?.to ?? least,
                      most: hunks[i + 1]?.from ?? most,
                  })
                : null;
            return (
                parts?.flatMap((each) => cut(playing, each, seams, source)) ?? [
                    hunk,
                ]
            );
        });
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
