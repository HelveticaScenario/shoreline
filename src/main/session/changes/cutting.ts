import type { Hunk } from '@shoreline/lang';
import type { Patch } from './patches';
import { isSeparator } from './telling';
import type { Unit } from './units';

/** Where one piece of code ends and the next one starts. */
interface Seam {
    readonly end: number;
    readonly start: number;
    /** Whether what is between them goes with the later one. */
    readonly isEarly?: boolean;
}

/** Where the code before `at` ends, less the space after it, or the commas too. */
function endOf(source: string, at: number, between = /\s/): number {
    let end = at;
    while (end > 0 && between.test(source[end - 1])) {
        end--;
    }
    return end;
}

/** Where a statement, or a new module or param, meets the code before it. */
export function seamsOf(
    { source, tree }: Patch,
    units: readonly Unit[],
): Seam[] {
    const comments = tree.parsed.comments.filter(({ start }, i, all) =>
        tree.slots.some(
            ({ span }) =>
                span.end <= start && (all[i - 1]?.start ?? 0) <= span.start,
        ),
    );
    const parts = units.flatMap(({ isBrace, isInOptions, now, played }) =>
        now && !played
            ? [
                  { isEarly: isInOptions, start: now.start },
                  ...(isBrace ? [{ isEarly: true, start: now.end }] : []),
              ]
            : [],
    );
    return [
        ...tree.slots.slice(1).map(({ span }, i) => ({
            end: endOf(source, tree.slots[i].span.end),
            start: span.start,
        })),
        ...comments.map(({ start }) => ({ end: endOf(source, start), start })),
        ...parts.map(({ isEarly, start }) => ({
            end: endOf(source, start, /[\s,]/),
            isEarly,
            start,
        })),
    ];
}

/**
 * New code cut at the seams in it. The space or comma between two pieces goes
 * with the one it was written with: the later one if the code starts with one,
 * unless it is whole lines written above a line. Blank lines around it are a piece of
 * their own, for whoever writes on them.
 */
export function cut(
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
    // What is new after code that was changed has the comma before it.
    const isChanged =
        from < to &&
        /^[^\s,]/.test(text) &&
        !seams.some(({ start }) => start === a);
    const isApartFirst = !isLines && (isChanged || /^[\s,]/.test(text));
    // Lines written below a line start with the break after it.
    const isAtEnd = !/\n$/.test(text) && /^(\n|$)/.test(playing.slice(to));
    // A line added where code was deleted is not what replaced that code.
    const isLineFirst = from < to && /^[ \t]*\n/.test(text);
    const places = seams
        .filter(({ start }) => a < start && start < b)
        .map(({ end, isEarly, start }) =>
            isEarly ||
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
    const last = isOnLine ? text.lastIndexOf('\n') + 1 : 0;
    const isBoth = text.slice(0, last).trim() && text.slice(last).trim();
    const cuts = [
        ...new Set([
            ...places,
            ...(isBoth ? [a + last] : []),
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
