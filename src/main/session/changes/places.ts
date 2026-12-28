import type { SourceSpan } from '@shoreline/lang';
import type { Change } from './changes';

/** A change, with where it is in the text everyone sees. */
export interface Place {
    readonly change: Change;
    readonly k: number;
    readonly start: number;
    readonly end: number;
}

/** Where each of `changes` is once all of them are made, `shift` further on. */
export function placesOf(changes: readonly Change[], shift = 0): Place[] {
    let by = shift;
    return changes.map((change, k) => {
        const start = change.from + by;
        const end = start + change.text.length;
        by = end - change.to;
        return { change, end, k, start };
    });
}

/** Whether a place has some of a change in it, or all of one that is empty. */
export const meets = (place: SourceSpan | null, change: SourceSpan) =>
    place !== null &&
    (change.start === change.end
        ? place.start < change.start && change.start < place.end
        : place.start < change.end && change.start < place.end);

/** Where what plays from `from` up to `to` is in the text everyone sees. */
export function liveSpan(
    places: readonly Place[],
    { end: to, start: from }: SourceSpan,
): SourceSpan {
    let [end, start] = [to, from];
    for (const { change, ...place } of places) {
        const by = place.end - change.to;
        if (change.to <= from) {
            start = from + by;
        } else if (change.from < from) {
            ({ start } = place);
        }
        if (change.from < to) {
            end = change.to <= to ? to + by : place.end;
        }
    }
    return { end, start };
}

/**
 * A stretch of a text from the start of the word that it starts in, and from the
 * dot before that if it is a method.
 */
export function wholeAt(
    text: string,
    kind: 'entry' | 'method' | 'statement',
    { end, start }: SourceSpan,
): SourceSpan {
    const isPart = kind === 'method' ? /[\w$]/ : /[^\s()[\]{},:;/]/;
    let first = start;
    while (first > 0 && isPart.test(text[first - 1])) {
        first--;
    }
    const isDotted = kind === 'method' && text[first - 1] === '.';
    return { end, start: isDotted ? first - 1 : first };
}

/** The code of a stretch of a text, as `wholeAt` has it. */
export function codeAt(
    text: string,
    kind: 'entry' | 'method' | 'statement',
    at: SourceSpan,
): string {
    const { end, start } = wholeAt(text, kind, at);
    return text.slice(start, end);
}

const MARKS = /^(?:[\s,]|\/\/|\/\*)*/;

/** Where the code of a stretch starts, after the marks of a comment. */
export const codeStart = (text: string, { end, start }: SourceSpan): number =>
    start + MARKS.exec(text.slice(start, end))![0].length;
