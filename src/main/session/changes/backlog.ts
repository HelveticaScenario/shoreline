import type { EditKind } from '../../../shared/sessionTypes';
import type { TextEdit } from './changes';

/** An edit, with who made it and how. */
export interface Written extends TextEdit {
    readonly author: string;
    readonly kind: EditKind;
}

const growthOf = ({ end, start, text }: TextEdit) =>
    text.length - (end - start);

const moved = (made: Written, by: number): Written => ({
    ...made,
    end: made.end + by,
    start: made.start + by,
});

/** Whether `next` is neither in nor right beside what `made` wrote. */
const isApart = ({ start, text }: TextEdit, next: TextEdit) =>
    next.end < start || start + text.length < next.start;

/** Whether none of `later`, written in turn since `made`, is beside it. */
function isLeft(made: Written, later: readonly Written[]): boolean {
    let at = made;
    for (const each of later) {
        if (!isApart(at, each)) {
            return false;
        }
        at = each.end < at.start ? moved(at, growthOf(each)) : at;
    }
    return true;
}

/** `made` and then `next` beside it as one edit, or null if they are two. */
function joined(made: Written, next: Written): Written | null {
    const last = made.start + made.text.length;
    const isTyping =
        made.author === next.author &&
        made.kind === 'typing' &&
        next.kind === 'typing';
    const isInside =
        made.text !== '' && made.start <= next.start && next.end <= last;
    const isDeletion = made.text === '' && next.text === '';
    return isTyping && (isInside || isDeletion)
        ? {
              ...made,
              end: made.end + Math.max(0, next.end - last),
              start: Math.min(made.start, next.start),
              text:
                  made.text.slice(0, Math.max(0, next.start - made.start)) +
                  next.text +
                  made.text.slice(next.end - made.start),
          }
        : null;
}

/**
 * `later`, written in turn since `made`, as they are without it, or null if any
 * is in or right beside what it wrote.
 */
export function without(
    made: Written,
    later: readonly Written[],
): Written[] | null {
    const left: Written[] = [];
    let at = made;
    for (const each of later) {
        if (!isApart(at, each)) {
            return null;
        }
        const isBefore = each.end < at.start;
        left.push(isBefore ? each : moved(each, -growthOf(at)));
        at = isBefore ? moved(at, growthOf(each)) : at;
    }
    return left;
}

/**
 * `backlog` with `next` written after it. What a performer goes on typing in
 * one place is one edit there, unless someone else writes there meanwhile, but
 * none of the edits before `from` changes.
 */
export function withWritten(
    backlog: readonly Written[],
    next: Written,
    from: number,
): Written[] {
    const both = [...backlog, next];
    /** The edits since `made`, each as it is once `next` is made before it. */
    let later: Written[] = [];
    let each = next;
    for (let k = backlog.length - 1; k >= from; k--) {
        const made = backlog[k];
        if (!isApart(made, each)) {
            const one = joined(made, each);
            return one && isLeft(made, backlog.slice(k + 1))
                ? [...backlog.slice(0, k), one, ...later]
                : both;
        }
        const isBefore = each.end < made.start;
        later = [isBefore ? moved(made, growthOf(each)) : made, ...later];
        each = isBefore ? each : moved(each, -growthOf(made));
    }
    return both;
}
