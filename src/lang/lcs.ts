import type { SourceSpan } from './ast';

/** Whether elements `i` and `j` of two sequences match. */
type Matches = (i: number, j: number) => boolean;

/** How well elements `i` and `j` of two sequences match: 0 if they do not. */
type Matching = (i: number, j: number) => number;

/** Elements `ci` and `li` of two sequences that match. */
interface Pair {
    ci: number;
    li: number;
}

/** Comparing every two elements of longer sequences than this takes too long. */
const MOST_COMPARISONS = 1_000_000;
/** What `closePairs` takes grows with the square of the differences it reads. */
const MOST_DIFFERENCES = 2_000;

/**
 * The longest common subsequence of two sequences of lengths `m` and `n`,
 * where `eq(i, j)` says whether their elements `i` and `j` match, as matched
 * `(ci, li)` index pairs in ascending order.
 */
export const lcsPairs = (m: number, n: number, eq: Matches): Pair[] =>
    bestPairs(m, n, (i, j) => Number(eq(i, j)));

/** The common subsequence that matches best in all, as `lcsPairs` gives one. */
export function bestPairs(m: number, n: number, matching: Matching): Pair[] {
    const dp: Int32Array[] = Array.from(
        { length: m + 1 },
        () => new Int32Array(n + 1),
    );
    for (let i = m - 1; i >= 0; i--) {
        const row = dp[i];
        const nextRow = dp[i + 1];
        for (let j = n - 1; j >= 0; j--) {
            const match = matching(i, j);
            row[j] = Math.max(
                nextRow[j],
                row[j + 1],
                match && nextRow[j + 1] + match,
            );
        }
    }
    const pairs: Pair[] = [];
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
        const match = matching(i, j);
        if (match && dp[i][j] === dp[i + 1][j + 1] + match) {
            pairs.push({ ci: i, li: j });
            i += 1;
            j += 1;
        } else if (dp[i + 1][j] >= dp[i][j + 1]) {
            i += 1;
        } else {
            j += 1;
        }
    }
    return pairs;
}

/**
 * A longest common subsequence as `lcsPairs` gives it, of sequences of any
 * length, or nothing where they differ by more than `MOST_DIFFERENCES`
 * elements. This is Myers' search: of the paths with each number of
 * differences, it keeps the furthest on each diagonal.
 */
function closePairs(m: number, n: number, eq: Matches): Pair[] {
    // How far into the first sequence path `at` with `d` differences gets,
    // `at` of them in that sequence and the others in the second.
    const ends: Int32Array[] = [];
    const startOf = (d: number, at: number): number =>
        Math.max(
            at < d ? ends[d - 1][at] : 0,
            at > 0 ? ends[d - 1][at - 1] + 1 : 0,
        );
    const inSecond = (i: number, d: number, at: number): number =>
        i + d - 2 * at;

    const pairsTo = (last: number, lastAt: number): Pair[] => {
        const pairs: Pair[] = [];
        let [at, i] = [lastAt, m];
        for (let d = last; d >= 0; d--) {
            const start = startOf(d, at);
            while (i > start) {
                i -= 1;
                pairs.push({ ci: i, li: inSecond(i, d, at) });
            }
            if (at > 0 && start === ends[d - 1][at - 1] + 1) {
                at -= 1;
                i -= 1;
            }
        }
        return pairs.reverse();
    };

    for (let d = 0; d <= MOST_DIFFERENCES; d++) {
        ends.push(new Int32Array(d + 1));
        for (let at = 0; at <= d; at++) {
            let i = startOf(d, at);
            let j = inSecond(i, d, at);
            while (i < m && j < n && eq(i, j)) {
                i += 1;
                j += 1;
            }
            ends[d][at] = i;
            if (i >= m && j >= n) {
                return pairsTo(d, at);
            }
        }
    }
    return [];
}

/** The matched pairs of the two, however long, as `lcsPairs` gives them. */
export const matchedPairs = (m: number, n: number, eq: Matches): Pair[] =>
    (m * n > MOST_COMPARISONS ? closePairs : lcsPairs)(m, n, eq);

/**
 * Where the two differ: what each has, `c` and `l`, between matched pairs. Long
 * sequences with little in common differ in one place, all of both.
 */
export function lcsGaps(
    m: number,
    n: number,
    eq: Matches,
): Array<{ c: SourceSpan; l: SourceSpan }> {
    const pairs = matchedPairs(m, n, eq);
    const gaps: Array<{ c: SourceSpan; l: SourceSpan }> = [];
    let i = 0;
    let j = 0;
    for (const { ci, li } of [...pairs, { ci: m, li: n }]) {
        if (ci > i || li > j) {
            gaps.push({ c: { end: ci, start: i }, l: { end: li, start: j } });
        }
        i = ci + 1;
        j = li + 1;
    }
    return gaps;
}
