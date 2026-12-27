import { codePieces, pieceAt } from '@shoreline/lang';
import type { Cleared } from './clearing';
import type { Written } from './backlog';
import { type Change, retell, type State, textOf } from './changes';
import { isBraceOf } from './marks';
import { readPatch } from './patches';
import { placesOf } from './places';
import { slidWith } from './sliding';
import { depthOf, isSeparator, isWord } from './telling';

/**
 * An edit to code that others added to a statement, with the space and commas
 * at either end of that told apart from the code, where the edit is in those,
 * or deletes only those, or leaves only those.
 */
export function marksApart({ made, state }: Cleared): Cleared {
    const live = textOf(state);
    const { end, start, text } = made;
    const isDeletion = isLooseIn(state, made);
    const { slots } = readPatch(state.playing).tree;
    const isInStatement = ({ from, to }: Change) =>
        (from === to || start === end) &&
        slots.some(
            ({ sourceText, span }) =>
                span.start < from &&
                to < span.start + sourceText.trimEnd().length,
        );
    const isLoose = (part: string) => isDeletion && isSeparator(part);
    // An argument is told by those before it, so it keeps the comma it has.
    const { pieces } = codePieces(live);
    const isEntry = ({ text: added }: Change, at: number) =>
        /^[\s,{}]*$/.test(added) ||
        (/[[{]/.test(pieces[pieceAt(pieces, at)]?.list ?? '') &&
            depthOf(live.slice(at, start)) === 0);
    const isComment = /^\s*\/\/[^\n]*$/.test(text);
    /** Where to tell what someone added, which is at `at`, apart. */
    const cutsIn = (change: Change, at: number): number[] => {
        if (end < at || at + change.text.length < start) {
            return [];
        }
        const from = Math.max(0, start - at);
        const to = Math.min(change.text.length, end - at);
        // Whoever comments code out holds it.
        if (isComment && /^[^\n]*\S/.test(change.text.slice(to))) {
            return [];
        }
        if (start === end) {
            const parts = [change.text.slice(0, from), change.text.slice(from)];
            const isBeside = parts.some(
                (part) =>
                    part.trim() === '' ||
                    (isEntry(change, at) && isSeparator(part)),
            );
            const isBeforeNote = isEntry(change, at)
                ? /^[\s,]*\/\//.test(parts[1])
                : /^\s*\/\//.test(parts[1]);
            return (isBeside || isBeforeNote) &&
                0 < from &&
                from < change.text.length
                ? [from]
                : [];
        }
        const [before, gone, after] = [
            change.text.slice(0, from),
            change.text.slice(from, to),
            change.text.slice(to),
        ];
        // What is left is one thing still, unless it is on one side of that.
        const isApart =
            isLoose(before + after) ||
            (isLoose(gone) && [before, after].some(isSeparator));
        return from < to && isApart
            ? [...(before === '' ? [] : [from]), ...(after === '' ? [] : [to])]
            : [];
    };
    /** Where to tell the braces that they typed apart from what goes in. */
    const cutsBeside = (change: Change, at: number): number[] =>
        !isSeparator(text) && isBraceOf(state, change)
            ? [start - at, end - at].filter(
                  (cut, i, all) =>
                      0 < cut && cut < change.text.length && cut !== all[i - 1],
              )
            : [];
    const next = placesOf(state.changes).reduceRight(
        (room, { change, start: at }, k) => {
            const { from, owner, text: added, to } = change;
            const cuts =
                owner === made.author
                    ? cutsBeside(change, at)
                    : isInStatement(change)
                      ? cutsIn(change, at)
                      : [];
            const parts = [0, ...cuts].map((cut, i) => ({
                from: i > 0 ? to : from,
                owner,
                text: added.slice(cut, cuts[i]),
                to,
            }));
            return cuts.length > 0
                ? retell(room, [k, k + 1], [from, to], parts)
                : room;
        },
        state,
    );
    return { made, state: next };
}

/**
 * What others typed right before code that plays, where the edit is in that code:
 * told as only what they typed. It is told with the code that it runs into, such
 * as the name of the track after it, until they type what ends it. An edit in the
 * word that it runs into is in what they typed too, since both are one word.
 */
export function beforePlaying(state: State, made: Written): State {
    const { changes, playing } = state;
    const { author, end, start } = made;
    for (const [k, { change, start: first }] of placesOf(changes).entries()) {
        const isBeside = (i: number) =>
            changes[i]?.owner === change.owner &&
            changes[i].from === changes[i - 1].to &&
            isSeparator(changes[i].text);
        let last = k + 1;
        while (isBeside(last) && changes[last].text !== '') {
            last++;
        }
        const run = changes.slice(k, isBeside(last) ? last + 1 : k + 1);
        const told = run.map((each) => each.text).join('');
        const replaced = playing.slice(change.from, run.at(-1)!.to);
        // The last line or option is told with the separator before it.
        const [lead] = /^[\s,]*/.exec(replaced)!;
        const before = told.startsWith(lead) ? lead.length : 0;
        const gone = replaced.slice(before);
        const to = first + told.length;
        const at = to - gone.length;
        const word = /^[\w$.]*/.exec(gone)![0].length;
        const isAll = start === at && gone.slice(end - at).trim() === '';
        if (
            change.owner !== author &&
            told.length > replaced.length &&
            told.endsWith(gone) &&
            word < gone.length &&
            (at + word < start || isAll) &&
            end <= to
        ) {
            const from = change.from + before;
            const text = told.slice(before, -gone.length);
            return retell(
                state,
                [k, k + run.length],
                [change.from, change.from + replaced.length],
                [{ ...change, from, text, to: from }],
            );
        }
    }
    return state;
}

/**
 * An entry that others added, of which an edit deletes the separators at the
 * start, told as after the same ones that play: the edit deletes those.
 */
export function afterPlaying(state: State, made: Written): State {
    const { changes, playing } = state;
    const { author, end, start, text } = made;
    const k = placesOf(changes).findIndex(({ change, ...place }) => {
        const lead = /^\s*,\s*/.exec(change.text)?.[0] ?? '';
        return (
            change.owner !== author &&
            change.from === change.to &&
            place.start <= start &&
            end <= place.start + lead.length &&
            playing.startsWith(lead, change.to)
        );
    });
    if (text !== '' || start === end || k === -1) {
        return state;
    }
    const { length } = /^[\s,]*/.exec(changes[k].text)![0];
    return slidWith(state, k, length);
}

/**
 * Whether an edit deletes something that code beside it can do without. A comma
 * that it takes to parse, or to keep two entries from being one, is none.
 */
function isLooseIn(state: State, { end, start, text }: Written): boolean {
    const live = textOf(state);
    return (
        text === '' &&
        !(isWord(live[start - 1]) && isWord(live[end])) &&
        !readPatch(live.slice(0, start) + live.slice(end)).broken.some(
            (each) => each.start <= start && start <= each.end,
        )
    );
}

/**
 * An entry that others added, told with the comma beside it again, where an
 * edit deletes that and the code cannot do without: whoever does holds it.
 */
export function withComma(state: State, made: Written): State {
    const { changes } = state;
    const { author, end, start, text } = made;
    const isComma = /^\s*,\s*$/.test(textOf(state).slice(start, end));
    if (text !== '' || !isComma || isLooseIn(state, made)) {
        return state;
    }
    return placesOf(changes).reduceRight((next, { change, ...place }, k) => {
        const other = changes[k + 1];
        const { from, owner, to } = change;
        const isRun =
            owner !== author &&
            owner === other?.owner &&
            from === to &&
            other.from === to &&
            other.to === to &&
            [change, other].some((each) => isSeparator(each.text));
        const both = { ...change, text: change.text + other?.text };
        return isRun && (place.end === start || place.end === end)
            ? retell(next, [k, k + 2], [from, to], [both])
            : next;
    }, state);
}
