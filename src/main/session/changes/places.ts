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
