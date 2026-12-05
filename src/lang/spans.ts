/** Text of a patch, from offset `start` up to `end`. */
export interface SourceSpan {
    start: number;
    end: number;
}

export function spanOf({ end, start }: SourceSpan): SourceSpan {
    return { end, start };
}

export function containsSpan(outer: SourceSpan, inner: SourceSpan): boolean {
    return outer.start <= inner.start && inner.end <= outer.end;
}

export function isSameSpan(a: SourceSpan, b: SourceSpan): boolean {
    return a.start === b.start && a.end === b.end;
}

/** Whether `a` and `b` have text in common. */
export function overlaps(a: SourceSpan, b: SourceSpan): boolean {
    return a.start < b.end && b.start < a.end;
}
