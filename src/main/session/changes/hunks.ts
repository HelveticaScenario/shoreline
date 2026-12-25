import { lcsPairs } from '@shoreline/lang';

/** The playing text from `from` to `to` that the text from `a` to `b` replaces. */
export interface Hunk {
    readonly from: number;
    readonly to: number;
    readonly a: number;
    readonly b: number;
}

/** More comparisons than this take too long between two keys. */
const MOST_COMPARISONS = 1_000_000;

const LINES = /[^\n]*\n|[^\n]+$/g;
/** A number with a point is one, so its point is not a module's. */
const TOKENS = /\d+\.\w*|[\w$]+|\s+|[^\w$\s]/g;

/** Where `whole` differs from what plays, as closely as can be told. */
export function hunksOf(playing: string, whole: Hunk, now: string): Hunk[] {
    return divide(whole, playing, now, LINES).flatMap((hunk) =>
        divide(hunk, playing, now, TOKENS),
    );
}

function divide(
    whole: Hunk,
    playing: string,
    now: string,
    pieces: RegExp,
): Hunk[] {
    const olds = playing.slice(whole.from, whole.to).match(pieces) ?? [];
    const news = now.slice(whole.a, whole.b).match(pieces) ?? [];
    if (olds.length * news.length > MOST_COMPARISONS) {
        return [whole];
    }
    // In this order, what is kept lines up with the first of its like that
    // plays: the value before a deleted module, not the end of the module.
    const pairs = lcsPairs(
        news.length,
        olds.length,
        (j, i) => olds[i] === news[j],
    );
    const startsOf = (all: readonly string[], first: number) => {
        const starts = [first];
        all.forEach((piece, i) => starts.push(starts[i] + piece.length));
        return starts;
    };
    const from = startsOf(olds, whole.from);
    const a = startsOf(news, whole.a);
    const hunks: Hunk[] = [];
    let i = 0;
    let j = 0;
    for (const { ci: added, li: played } of [
        ...pairs,
        { ci: news.length, li: olds.length },
    ]) {
        if (played > i || added > j) {
            hunks.push({
                a: a[j],
                b: a[added],
                from: from[i],
                to: from[played],
            });
        }
        i = played + 1;
        j = added + 1;
    }
    return hunks;
}
