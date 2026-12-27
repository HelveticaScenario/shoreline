import type { SourceSpan } from '../ast';
import { codePieces, type ListKind, pieceAt } from '../codePieces';
import { listParts, optionsOf, type Part, spanOf } from './listParts';
import {
    isBack,
    isNew,
    type UndoneChar,
    type Version,
    versionOf,
    wordsIn,
} from './undoneText';

/** Whether nothing keeps some code apart from what comes after it, or before. */
export const goesOn = (code: string) => !/(?:^|[,;\n([{])\s*$/.test(code);
export const goesOnFrom = (code: string) => !/^\s*(?:$|[,;\n)\]}])/.test(code);

const isCode = ({ text }: UndoneChar) => /[^\s,]/.test(text);

/** Has what would be part of no code be gone, though undoing the step leaves it. */
export function dropStrays(
    chars: readonly UndoneChar[],
    before: Version,
    stays: boolean[],
): void {
    dropBare(chars, stays);
    dropWritten(chars, stays);
    dropLost(chars, before, stays);
    dropCommas(chars, stays);
}

/** Has nothing come back where others wrote over what took its place. */
function dropWritten(chars: readonly UndoneChar[], stays: boolean[]): void {
    let back: number[] = [];
    /** How many brackets of what comes back are open. */
    let depth = 0;
    let last: UndoneChar | undefined;
    /** How many were where others took out what the step wrote. */
    let over: number | null = null;
    const isWritten = (char: UndoneChar | undefined) =>
        char !== undefined && isNew(char) && isCode(char);
    chars.forEach((char, i) => {
        if (stays[i] && isBack(char)) {
            back.push(i);
            depth += depthOf(char.text);
        } else if (stays[i]) {
            const code = back.map((k) => chars[k].text).join('');
            const isTheirs =
                (isWritten(char) && goesOn(code)) ||
                (isWritten(last) && goesOnFrom(code));
            if (over === depth && isTheirs) {
                // What comes back together was one piece of code but for this.
                const from = char.is ? 0 : lastValueOf(code);
                back.slice(from).forEach((k) => (stays[k] = false));
            }
            back = [];
            depth = 0;
            over = null;
            last = char;
        } else if (char.isTaken) {
            over = depth;
        } else if (char.is && isCode(char)) {
            over = null;
        }
    });
}

const depthOf = (text: string) =>
    /[([{]/.test(text) ? 1 : /[)\]}]/.test(text) ? -1 : 0;

/** Where the value that some code ends with starts. */
function lastValueOf(code: string): number {
    const { pieces } = codePieces(code);
    let start = code.length;
    for (let k = pieces.length - 1; k >= 0; k--) {
        const { closes, end, text } = pieces[k];
        if (end !== start || !/^(?:[\w$.)\]}]|["'`].*)$/s.test(text)) {
            break;
        }
        k = closes ?? k;
        ({ start } = pieces[k]);
    }
    return start;
}

/** A stretch of code that is one thing. */
interface Unit extends SourceSpan {
    /** What is in a pair of brackets, which is gone if both of them are. */
    readonly entries?: readonly SourceSpan[];
}

/** Each word, string, entry, statement and pair of brackets, less any options. */
export function unitsOf(source: string): Unit[] {
    const { parts, pieces } = listParts(source);
    const spans: Unit[] = wordsIn(source);
    spans.push(...pieces.filter(({ end, start }) => end - start > 1));
    const visit = (all: readonly Part[], kind: ListKind) => {
        for (const part of all) {
            const options = optionsOf(part, kind);
            if (!options) {
                spans.push(spanOf(pieces, part));
            }
            for (const list of part.lists) {
                if (list !== options) {
                    const entries = list.parts.map((each) =>
                        spanOf(pieces, each),
                    );
                    spans.push({ ...spanOf(pieces, list), entries });
                }
                visit(list.parts, list.kind);
            }
        }
    };
    visit(parts, '');
    return spans;
}

/** Has nothing come back of a unit that others took out, or an end of it. */
function dropLost(
    chars: readonly UndoneChar[],
    before: Version,
    stays: boolean[],
): void {
    /** How much comes back before each character of the text there was. */
    const backs = [0];
    before.at.forEach((i) =>
        backs.push(backs.at(-1)! + (isBack(chars[i]) && stays[i] ? 1 : 0)),
    );
    if (backs.at(-1) === 0) {
        return;
    }
    /** The next character that is there or comes back, from each on. */
    const nexts: (UndoneChar | undefined)[] = [];
    for (let i = chars.length - 1; i >= 0; i--) {
        nexts[i] = chars[i].is || stays[i] ? chars[i] : nexts[i + 1];
    }
    /** Whether what others wrote in place of one that is gone comes back. */
    const isReplaced = (i: number) => {
        const next = nexts[i];
        return next !== undefined && isNew(next) && !next.is;
    };
    const isRest = (i: number) => !isBack(chars[i]) && isCode(chars[i]);
    const isLost = (i: number) => isRest(i) && !stays[i] && !isReplaced(i);
    /** Whether something that the step wrote is still there between two others. */
    const isGoing = (first: number, last: number) =>
        chars.slice(first, last).some((char) => char.is && !char.stays);
    /** The places of the entries that have code which is still there. */
    const leftIn = (entries: readonly SourceSpan[]) =>
        entries
            .map((entry) => before.at.slice(entry.start, entry.end))
            .filter((at) => at.some((i) => isRest(i) && stays[i]))
            .flat();
    for (const { end, entries, start } of unitsOf(before.text)) {
        if (backs[start] === backs[end]) {
            continue;
        }
        const all = before.at.slice(start, end);
        const ends = [all.at(0)!, all.at(-1)!];
        const isOpen = entries
            ? ends.every(isLost)
            : ends.some(isLost) && !all.some((i) => isRest(i) && stays[i]);
        if (isOpen && !isGoing(ends[0], ends[1])) {
            // What someone took from around an entry leaves that as it is.
            const left = new Set(entries && leftIn(entries));
            all.filter((i) => isBack(chars[i]) && !left.has(i)).forEach(
                (i) => (stays[i] = false),
            );
        }
    }
}

/** Code that goes on from what is before it, and code that needs what is next. */
const GOES_ON = /^[.([?:=+*/%&|<>-]/;
const JOINS = /^[?:=+*/%&|<>!-]$/;

/**
 * Has nothing come back that others wrote, and the step took out, where what it
 * was part of is gone.
 */
function dropBare(chars: readonly UndoneChar[], stays: boolean[]): void {
    const isTheirs = (char: UndoneChar | undefined) =>
        char !== undefined && isNew(char) && !char.is;
    if (!chars.some(isTheirs)) {
        return;
    }
    const { pieces } = codePieces(chars.map(({ text }) => text).join(''));
    /** The bracket that each piece is in. */
    const around: (number | undefined)[] = [];
    pieces.forEach(({ closes }, k) => {
        const isIn = pieces[k - 1]?.opens !== undefined;
        const last = isIn ? k - 1 : around[k - 1];
        around.push(closes === undefined ? last : around[closes]);
    });
    /** Whether one starts a line that is not in any brackets. */
    const isFirst = (k: number) =>
        around[k] === undefined &&
        chars
            .slice(pieces[k - 1]?.end ?? 0, pieces[k].start)
            .some(({ text }) => text === '\n');
    const isLeft = (k: number) => stays[pieces[k]?.start];
    /** What joins the value at a piece to the code before it, if any does. */
    const joinOf = (k: number): number | null => {
        const isSign = pieces[k].text === '-' && !isLeft(k - 1);
        const isPart =
            GOES_ON.test(pieces[k].text) && k - 1 !== around[k] && !isSign;
        if (isPart) {
            return pieces[k - 1]?.text === ',' ? null : k - 1;
        }
        let at = k;
        while (
            !isFirst(at) &&
            pieces[at - 1] &&
            at - 1 !== around[k] &&
            !/^[,;]$/.test(pieces[at - 1].text)
        ) {
            at = pieces[at - 1].closes ?? at - 1;
            if (JOINS.test(pieces[at].text)) {
                return at;
            }
        }
        return null;
    };
    for (let from = 0; from < chars.length; from++) {
        let to = from;
        while (isTheirs(chars[to])) {
            to++;
        }
        const run = chars.slice(from, to);
        const code = run.findIndex(isCode);
        const at =
            code === -1 ? run.findIndex(({ text }) => text === ',') : code;
        const k = pieceAt(pieces, from + at);
        // A comment is part of nothing.
        if (at !== -1 && pieces[k]?.start < to) {
            const { closes, start, text } = pieces[k];
            const isInside = start < from + at && !/^[\w$]$/.test(text);
            const join = code === -1 ? null : joinOf(k);
            const needs =
                closes === undefined
                    ? [around[k], isInside ? k : null, join]
                    : [closes];
            if (needs.some((i) => i != null && !isLeft(i))) {
                stays.fill(false, from, to);
            }
        }
        from = to;
    }
}

/** Has no comma of others stay, or come back, at the end of a list without its entry. */
function dropCommas(chars: readonly UndoneChar[], stays: boolean[]): void {
    const { at, text } = versionOf(chars, ({ is }, i) => is || stays[i]);
    const { pieces } = codePieces(text);
    const isLeft = ({ start }: SourceSpan) => stays[at[start]];
    pieces.forEach((piece, k) => {
        if (
            piece.text === ',' &&
            piece.list !== '' &&
            isNew(chars[at[piece.start]]) &&
            pieces[k - 1] &&
            !isLeft(pieces[k - 1])
        ) {
            // The list ends where it did, though its brackets may be gone.
            const next = pieces
                .slice(k + 1)
                .find((each) => isLeft(each) || (each.closes ?? k) < k);
            if (!next || next.closes !== undefined) {
                const { length } = /^,\s*/.exec(text.slice(piece.start))![0];
                at.slice(piece.start, piece.start + length).forEach(
                    (i) => (stays[i] = false),
                );
            }
        }
    });
}
