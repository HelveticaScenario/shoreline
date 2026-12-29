import { codePieces, pieceAt } from '../codePieces';
import {
    applyEdits,
    type EditedText,
    offsetAfter,
    offsetBefore,
    type SourceEdit,
} from '../textEdit';

/** A stretch of a text, with where it is in each text that it can be from. */
export interface Stretch {
    readonly start: number;
    readonly end: number;
    readonly from: readonly (number | null)[];
}

/** A text put together from pieces of others. */
export interface Pieced {
    readonly source: string;
    readonly texts: readonly string[];
    readonly stretches: readonly Stretch[];
    /** Where two pieces meet that are not together in any of them. */
    readonly seams: readonly number[];
    /** Those where a comment that is on the line before can end. */
    readonly ends: readonly number[];
    /** Where a piece starts with a comma that someone put first. */
    readonly leads: readonly number[];
    /** Which of the texts is what plays, where one of them is. */
    readonly plays?: number;
    /** Whether a method is of what comes before it, whatever it was of. */
    readonly movesMethods?: boolean;
}

/** Where a character of the pieced text is in a text that has it. */
interface Origin {
    readonly place: number;
    readonly text: string;
}

const isComma = (text: string) => text === ',';
const isClosing = (text: string) => /^[)\]}]$/.test(text);
/** Whether a method or a property is at an offset. */
const isMethod = (source: string, at: number) =>
    /^\.[a-z_$]/i.test(source.slice(at, at + 2));

/** The first piece of code after an offset, or the last one before it. */
function nextTo({ place, text }: Origin, by: -1 | 1): string {
    const { pieces } = codePieces(text);
    const k = pieceAt(pieces, place);
    const { end, start } = pieces[k] ?? { end: -1, start: -1 };
    if (by > 0 ? end === place + 1 : start === place) {
        return pieces[k + by]?.text ?? '';
    }
    // Broken code before it has made one piece of it and what is next to it.
    return by > 0
        ? text
              .slice(place + 1)
              .trimStart()
              .charAt(0)
        : text.slice(0, place).trimEnd().slice(-1);
}

/** Stands for what is left out of a text, which nobody can type. */
export const GAP = '\0';

/** Whether a text has nothing more next to some of its code. */
const isNothing = (text: string) => text === '' || text === GAP;

/** Whether an entry ends at a place, as a value that is last in a text does. */
function isEnd(origin: Origin): boolean {
    const next = nextTo(origin, 1);
    const char = origin.text.charAt(origin.place);
    return isNothing(next)
        ? /[\w$)\]}"'`]/.test(char)
        : /^[,)\]}]$/.test(next) && !/[:=]/.test(char);
}

/** Whether an entry starts at a place, as a value that is first in a text does. */
function isStart(origin: Origin): boolean {
    const prior = nextTo(origin, -1);
    return isNothing(prior)
        ? /[\w${"'`]/.test(origin.text.charAt(origin.place))
        : /^[,([{]$/.test(prior);
}

/** Whether two places in a text have no code between them. */
function isTogether(one: Origin, other: Origin): boolean {
    const { pieces } = codePieces(one.text);
    const [k, next] = [one, other].map(({ place }) => pieceAt(pieces, place));
    return (
        pieces[k]?.end === one.place + 1 &&
        pieces[next]?.start === other.place &&
        next === k + 1
    );
}

/**
 * Whether the code that ends at a place and the code that starts at another are
 * of two entries. A text that has both can tell. If none has, one was replaced,
 * and the other goes on from what that became unless it starts an entry there.
 */
function isApart(ends: readonly Origin[], starts: readonly Origin[]): boolean {
    const both = ends.flatMap((one) =>
        starts
            .filter(
                ({ place, text }) =>
                    text === one.text &&
                    !text.slice(one.place, place).includes(GAP),
            )
            .map((other) => ({ one, other })),
    );
    return both.length > 0
        ? !both.some(({ one, other }) => isTogether(one, other)) &&
              both.some(({ one, other }) => isEnd(one) || isStart(other))
        : ends.some(isEnd) && starts.some(isStart);
}

/**
 * The edits that leave one comma between each two entries of a pieced text, and
 * nothing in a comment that is not in one elsewhere. Code that was apart in the
 * text that has it is apart in this one, and nothing but its seams is touched.
 */
export function joinedAtSeams(pieced: Pieced): readonly SourceEdit[] {
    const { ends, leads, seams, source, stretches, texts } = pieced;
    if (ends.length + leads.length + seams.length === 0) {
        return [];
    }
    /** Where what is at `at` is from. */
    const originsOf = (at: number): Origin[] => {
        const { from, start } = stretches[pieceAt(stretches, at)];
        return from.flatMap((origin, i) =>
            origin === null
                ? []
                : [{ place: origin + at - start, text: texts[i] }],
        );
    };
    const breaks = applyEdits(source, breaksFor(source, ends, originsOf));
    const edits = separatorsFor(breaks, pieced, originsOf);
    return [...edits, ...breaks.edits].sort(
        (a, b) => a.start - b.start || a.end - b.end,
    );
}

/** Whether a character is in no comment of the text that it is from. */
const isOut = ({ place, text }: Origin): boolean =>
    codePieces(text).comments.every(
        ({ end, start }) => place <= start || end <= place,
    );

/**
 * Whether what is at `next` is on one line in some text with the code before it
 * that is in a comment from `start` on. A line that someone breaks in two is one
 * still, but not where they wrote other lines in between.
 */
function isOfLine(
    source: string,
    start: number,
    next: number,
    originsOf: (at: number) => readonly Origin[],
): boolean {
    const between = originsOf(next).flatMap(({ place, text }) => {
        for (let at = next - 1; at >= start; at--) {
            const prior = originsOf(at).find((each) => each.text === text);
            if (prior && /\S/.test(source[at])) {
                return text.slice(prior.place + 1, place);
            }
        }
        return [];
    });
    return (
        between.some((code) => !code.includes('\n')) &&
        !between.some((code) => /\n.*\S.*\n/.test(code))
    );
}

/** The line breaks that keep what comes next out of the comment before it. */
function breaksFor(
    source: string,
    ends: readonly number[],
    originsOf: (at: number) => readonly Origin[],
): SourceEdit[] {
    return codePieces(source).comments.flatMap(({ end, start }) => {
        if (source[start + 1] !== '/') {
            return [];
        }
        const at = ends.find((line) => {
            if (line <= start || end <= line) {
                return false;
            }
            const next = line + source.slice(line, end).search(/\S/);
            return (
                // One that nothing is on yet is for what comes after it.
                source.slice(start + 2, line).trim() !== '' &&
                line <= next &&
                originsOf(next).every(isOut) &&
                !isOfLine(source, start + 2, next, originsOf)
            );
        });
        if (at === undefined) {
            return [];
        }
        const line = source.slice(source.lastIndexOf('\n', start - 1) + 1);
        const [space] = /^[^\S\n]*/.exec(line)!;
        return [{ end: at, start: at, text: `\n${space}` }];
    });
}

function separatorsFor(
    update: EditedText,
    { leads, movesMethods, plays, seams, texts }: Pieced,
    originsOf: (at: number) => readonly Origin[],
): SourceEdit[] {
    const { edits: breaks, text: source } = update;
    const { pieces } = codePieces(source);
    const edits = new Map<number, SourceEdit>();
    const before = (offset: number) => offsetBefore(update, offset);
    /** Where the last of a piece is from, and the first of the one after. */
    const endsOf = (k: number) => originsOf(before(pieces[k].end - 1));
    const startsOf = (k: number) => originsOf(before(pieces[k].start));
    /** Whether a piece and the next are side by side in a text that has both. */
    const isWritten = (k: number) =>
        endsOf(k).some((one) =>
            startsOf(k + 1).some(
                (other) => other.text === one.text && isTogether(one, other),
            ),
        );
    const played = plays === undefined ? null : texts[plays];
    /** Whether a piece is none of what plays. */
    const isNew = (k: number) =>
        played !== null && startsOf(k).every(({ text }) => text !== played);
    /** Whether a comma was between two options, whose braces are gone. */
    const isOption = (k: number) =>
        startsOf(k).some(({ place, text }) => {
            const { pieces: all } = codePieces(text);
            // A comma in a comment that ends the text is before no code.
            return all[pieceAt(all, place)]?.list === '{';
        });
    for (const seam of [...leads, ...seams]) {
        const at = offsetAfter(breaks, seam)!;
        const next = pieceAt(pieces, at);
        // What it leaves out was in a string.
        if (!pieces[next] || pieces[next].start < at) {
            continue;
        }
        let first = next - 1;
        while (isComma(pieces[first]?.text)) {
            first--;
        }
        let last = next;
        while (isComma(pieces[last]?.text)) {
            last++;
        }
        const [one, other] = [pieces[first], pieces[last]];
        const list = one?.opens ?? one?.list;
        // One that nothing closes can hold code that is no entry of it.
        const isList = () =>
            pieces.some(
                ({ closes }, k) =>
                    k >= last && closes !== undefined && closes <= first,
            );
        if (!one || !other || !list || !isList()) {
            continue;
        }
        const commas = pieces.slice(first + 1, last);
        const isFirst = one.opens !== undefined;
        if (commas.length === 0) {
            if (
                !isFirst &&
                !isClosing(other.text) &&
                // An option's name needs the value that comes next.
                one.text !== ':' &&
                !(movesMethods && isMethod(source, other.start)) &&
                isApart(endsOf(first), startsOf(last))
            ) {
                const end = before(one.end - 1) + 1;
                const isSpaced = /\s/.test(source[one.end]);
                edits.set(end, {
                    end,
                    start: end,
                    text: isSpaced ? ',' : ', ',
                });
            }
            continue;
        }
        // An argument is what it is by those before it, so it needs them.
        const extra = isFirst
            ? commas.filter((_, i) => list !== '(' || isOption(first + 1 + i))
            : commas.slice(1);
        const isLead = isFirst && leads.includes(before(commas[0].start));
        // Of two before an option that is new with one of them, one plays.
        const isDoubled =
            list === '{' &&
            isNew(last) &&
            commas.some((_, i) => isNew(first + 1 + i)) &&
            commas.some((_, i) => !isNew(first + 1 + i));
        const isHole =
            !isLead &&
            !isDoubled &&
            extra.some((_, i) =>
                isWritten(first + commas.length - extra.length + i),
            );
        if (!isHole) {
            for (const { start } of extra) {
                const edit = withoutComma(update, start);
                edits.set(edit.start, edit);
            }
        }
    }
    return [...edits.values()];
}

/** The edit that takes out a comma that no entry is before. */
function withoutComma(update: EditedText, at: number): SourceEdit {
    const { text: source } = update;
    const isSpaced = /[\s([]/.test(source.charAt(at - 1));
    // One that is all of its line goes with the line.
    const isLine = /\n[ \t]*$/.test(source.slice(0, at));
    const space = isLine ? /^\s*/ : isSpaced ? /^[ \t]*/ : /^/;
    const { length } = space.exec(source.slice(at + 1))![0];
    const [start, end] = [at, at + length].map((each) =>
        offsetBefore(update, each),
    );
    return { end: end + 1, start, text: '' };
}
