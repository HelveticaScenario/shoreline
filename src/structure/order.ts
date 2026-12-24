const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/** A key halfway between two, either of which may be absent. */
function midpoint(before: string, after: string | undefined): string {
    const differs = (after ?? '')
        .split('')
        .findIndex((digit, i) => (before[i] ?? '0') !== digit);
    const shared = differs < 0 ? 0 : differs;
    if (after && shared > 0) {
        return (
            after.slice(0, shared) +
            midpoint(before.slice(shared), after.slice(shared))
        );
    }
    const low = before ? DIGITS.indexOf(before[0]) : 0;
    const high = after ? DIGITS.indexOf(after[0]) : DIGITS.length;
    if (high - low > 1) {
        return DIGITS[Math.round((low + high) / 2)];
    }
    return after && after.length > 1
        ? after[0]
        : DIGITS[low] + midpoint(before.slice(1), undefined);
}

/**
 * A key that sorts between two others, by plain string comparison. `unique`
 * keeps keys made for one place on several computers apart; it holds digits
 * and letters only and ends in neither `0`.
 */
export function keyBetween(
    before: string | undefined,
    after: string | undefined,
    unique: string,
): string {
    let limit = after;
    while (true) {
        const middle = midpoint(before ?? '', limit);
        const key = middle + unique;
        if (after === undefined || key < after) {
            return key;
        }
        limit = middle;
    }
}
