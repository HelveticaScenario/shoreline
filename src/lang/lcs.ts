import type { SourceSpan } from './ast';

/**
 * The longest common subsequence of two sequences of lengths `m` and `n`,
 * where `eq(i, j)` says whether their elements `i` and `j` match, as matched
 * `(ci, li)` index pairs in ascending order.
 */
export function lcsPairs(
    m: number,
    n: number,
    eq: (i: number, j: number) => boolean,
): Array<{ ci: number; li: number }> {
    const dp: Int32Array[] = Array.from(
        { length: m + 1 },
        () => new Int32Array(n + 1),
    );
    for (let i = m - 1; i >= 0; i--) {
        const row = dp[i];
        const nextRow = dp[i + 1];
        for (let j = n - 1; j >= 0; j--) {
            row[j] = eq(i, j)
                ? nextRow[j + 1] + 1
                : Math.max(nextRow[j], row[j + 1]);
        }
    }
    const pairs: Array<{ ci: number; li: number }> = [];
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
        if (eq(i, j)) {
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

/** Where the two differ: what each has, `c` and `l`, between matched pairs. */
export function lcsGaps(
    m: number,
    n: number,
    eq: (i: number, j: number) => boolean,
): Array<{ c: SourceSpan; l: SourceSpan }> {
    const gaps: Array<{ c: SourceSpan; l: SourceSpan }> = [];
    let i = 0;
    let j = 0;
    for (const { ci, li } of [...lcsPairs(m, n, eq), { ci: m, li: n }]) {
        if (ci > i || li > j) {
            gaps.push({ c: { end: ci, start: i }, l: { end: li, start: j } });
        }
        i = ci + 1;
        j = li + 1;
    }
    return gaps;
}
