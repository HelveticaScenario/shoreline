import {
    codePieces,
    joinedAtSeams,
    type SourceEdit,
    type Stretch,
} from '@shoreline/lang';
import { type Change, type State, textOf } from './changes';

/**
 * The commas and line breaks that an update has besides its sender's own. What
 * others typed is left out of it, and that can be what kept two entries apart.
 */
export function commasFor(
    state: State,
    plays: ReadonlySet<Change>,
    source: string,
): readonly SourceEdit[] {
    const { changes, playing } = state;
    const everyones = textOf(state);
    const { comments } = codePieces(everyones);
    const stretches: Stretch[] = [];
    const seams = new Set<number>();
    const leads: number[] = [];
    const ends: number[] = [];
    let at = 0;
    let liveAt = 0;
    let last = 0;
    const add = (
        length: number,
        live: number | null,
        played: number | null,
    ) => {
        if (length > 0) {
            stretches.push({
                end: at + length,
                from: [live, played],
                start: at,
            });
            at += length;
        }
    };
    const addKept = (to: number) => {
        add(to - last, liveAt, last);
        liveAt += to - last;
    };
    for (const [k, change] of changes.entries()) {
        const prior = k > 0 ? changes[k - 1] : undefined;
        const { from, text, to } = change;
        addKept(from);
        if (plays.has(change)) {
            if (/^\s*,/.test(text)) {
                leads.push(at + text.indexOf(','));
            }
            add(text.length, liveAt, null);
        } else {
            // New text, and what goes on after a line break, is on its own.
            const isEnd =
                text.includes('\n') || stretches.at(-1)?.from[1] === null;
            // What is in a comment is there in place of what plays. At the end of
            // one that was put in front of code, that is what was on its line and
            // not what was below it: what played after other code, or what a
            // space is left of.
            const first = liveAt + text.length - text.trimStart().length;
            const isOnlyNote =
                prior?.to === from && /(?:^|\n)\s*\/\/.*$/.test(prior.text);
            const wasOnLine =
                isOnlyNote &&
                (playing.slice(0, from).split('\n').at(-1)!.trim() !== '' ||
                    /\s/.test(everyones[first - 1] ?? ''));
            const isInComment = comments.some(
                ({ end, start }) =>
                    start < first &&
                    (first < end || (first === end && wasOnLine)),
            );
            for (const length of [to - from, 0]) {
                seams.add(at);
                if (isEnd && !(isInComment && length > 0)) {
                    ends.push(at);
                }
                add(length, null, from);
            }
        }
        liveAt += text.length;
        last = to;
    }
    addKept(playing.length);
    return joinedAtSeams({
        ends,
        leads,
        plays: 1,
        seams: [...seams],
        source,
        stretches,
        texts: [everyones, playing],
    });
}
