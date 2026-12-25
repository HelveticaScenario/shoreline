/** The range and default a parameter's docs state, if any. */
export interface DocHints {
    range?: { min: number; max: number };
    defaultValue?: number;
}

const NUM = String.raw`[-−]?\d+(?:\.\d+)?`;
const RANGE_RE = new RegExp(String.raw`(${NUM})\s*(?:–|\.\.)\s*(${NUM})`);
const SYMMETRIC_RE = new RegExp(String.raw`±\s*(${NUM})`);
const DEFAULT_RE = new RegExp(
    String.raw`\bdefault(?:s to)?:?\s+(${NUM})(?!\w|\.\d)`,
    'i',
);

const num = (text: string): number => Number(text.replace('−', '-'));

/** The `lo–hi`, `lo..hi` or `±n` range and the `default N` in doc text. */
export function docHints(text: string): DocHints {
    const hints: DocHints = {};
    const range = RANGE_RE.exec(text);
    const symmetric = SYMMETRIC_RE.exec(text);
    if (range) {
        const [min, max] = [num(range[1]), num(range[2])];
        if (min < max) {
            hints.range = { max, min };
        }
    } else if (symmetric) {
        const max = num(symmetric[1]);
        if (max > 0) {
            hints.range = { max, min: -max };
        }
    }
    const def = DEFAULT_RE.exec(text);
    if (def) {
        hints.defaultValue = num(def[1]);
    }
    return hints;
}

export function hasHints(hints: DocHints): boolean {
    return hints.range !== undefined || hints.defaultValue !== undefined;
}
