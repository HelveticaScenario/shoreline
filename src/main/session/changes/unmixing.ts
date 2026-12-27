import type { Hunk, SourceSpan } from '@shoreline/lang';
import type { Limits } from './dividing';

/**
 * Statements written where others were deleted, as an addition and a deletion
 * that each leave every statement on a line of its own, or null if none do.
 * The addition is the later of the two if `isAfter` what was deleted.
 */
export function statementsApart(
    playing: string,
    source: string,
    hunk: Hunk,
    { least, most }: Limits,
    isAfter: boolean,
): Hunk[] | null {
    const { a, b, from, to } = hunk;
    const below =
        to < most && playing[to] === '\n'
            ? [{ ...hunk, b: b + 1, to: to + 1 }]
            : [];
    const above =
        from > least && playing[from - 1] === '\n'
            ? [{ ...hunk, a: a - 1, from: from - 1 }]
            : [];
    // The line break before what is gone from a statement is part of that.
    const ways = isAfter
        ? [...above, hunk, ...below]
        : [hunk, ...below, ...above];
    for (const each of ways) {
        const text = source.slice(each.a, each.b);
        const was = playing.slice(each.from, each.to);
        if (!isAfter && (text.endsWith('\n') || was.startsWith('\n'))) {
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

/**
 * A change to the code before entries that were deleted, or to the code after
 * them, or new space beside them, apart from deleting them.
 */
export function besideGone(
    playing: string,
    source: string,
    hunk: Hunk,
    gone: readonly SourceSpan[],
): Hunk[] {
    const { a, b, from, to } = hunk;
    const inside = gone.filter(({ end, start }) => from <= start && end <= to);
    const [first, last] = [inside.at(0), inside.at(-1)];
    if (a === b || !first || !last) {
        return [hunk];
    }
    const text = source.slice(a, b);
    const was = playing.slice(from, to);
    if (text.trim() === '' && !was.startsWith(text) && !was.endsWith(text)) {
        return [
            { ...hunk, to: from },
            { ...hunk, a: b },
        ];
    }
    const before = playing.slice(from, first.start).replace(/[\s,]+$/, '');
    const after = playing.slice(last.end, to).replace(/^[\s,]+/, '');
    if ((before === '') === (after === '')) {
        return [hunk];
    }
    return before === ''
        ? [
              { ...hunk, b: a, to: to - after.length },
              { ...hunk, from: to - after.length },
          ]
        : [
              { ...hunk, to: from + before.length },
              { ...hunk, a: b, from: from + before.length },
          ];
}

/**
 * Code beside a comment that was put past it, as it plays: what is in the
 * comment is new, and what was there is deleted. Null if there is none.
 */
export function commentApart(
    playing: string,
    source: string,
    { a, b, from, to }: Hunk,
    comments: readonly SourceSpan[],
): Hunk[] | null {
    const was = playing.slice(from, to);
    const last = from + was.trimEnd().length;
    const first = to - was.trimStart().length;
    for (const { end, start } of comments) {
        if (start < a || end > b || was.includes(source.slice(start, end))) {
            continue;
        }
        const before = source.slice(a, start).trimEnd();
        if (before !== '' && was.trimEnd().endsWith(before)) {
            return [
                { a, b: a, from, to: last - before.length },
                { a: a + before.length, b, from: last, to },
            ];
        }
        const after = source.slice(end, b).trimStart();
        if (after !== '' && was.trimStart().startsWith(after)) {
            return [
                { a, b: b - after.length, from, to: first },
                { a: b, b, from: first + after.length, to },
            ];
        }
    }
    return null;
}

/**
 * Entries written where others were deleted, as an addition and a deletion that
 * each have the comma beside them, or none if there is no other entry. What
 * someone else writes before the new ones then is before those deleted too.
 */
export function entriesApart(
    playing: string,
    source: string,
    hunk: Hunk,
    { least, most }: Limits,
): Hunk[] {
    const { a, b, from, to } = hunk;
    // What is the same on either side of it.
    const after = /^\s*,\s*/.exec(playing.slice(to, most))?.[0] ?? '';
    const before = /,\s*$/.exec(playing.slice(least, from))?.[0] ?? '';
    const wider = [
        hunk,
        { ...hunk, b: b + after.length, to: to + after.length },
        { ...hunk, a: a - before.length, from: from - before.length },
    ];
    const whole =
        wider.find((each) => {
            const both = [
                source.slice(each.a, each.b),
                playing.slice(each.from, each.to),
            ];
            return [/,\s*$/, /^\s*,/].some((comma) =>
                both.every((text) => comma.test(text)),
            );
        }) ?? hunk;
    return [
        { ...whole, to: whole.from },
        { ...whole, a: whole.b },
    ];
}
