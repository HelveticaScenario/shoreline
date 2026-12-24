import { parseShoreline } from '@shoreline/lang';
import { markAround, waysToEdit, waysToMake } from './guard';
import { type Guarded, isClosed, isCode, put, type TextEdit } from './marks';

export interface Typed extends Guarded {
    /** False if the statements the edit is in do not all parse after it. */
    readonly isReadable: boolean;
}

/** What can stand in for code an edit leaves out, at the caret. */
const FILLS = ['', '_', '_ : _'];

/** A stretch of a patch that an edit is in, up to the next statement. */
interface Region {
    readonly source: string;
    readonly start: number;
    readonly end: number;
    /** The edit, in offsets of the region. */
    readonly edit: TextEdit;
    readonly pieces: readonly Piece[];
}

/**
 * Makes an edit to a patch, completed so that the statements it is in parse,
 * with a `_` where code is missing. An edit that nothing completes stays as it
 * was made, with its brackets and texts closed where they can be, so that no
 * other statement is taken in. Only a paste into code that parses is refused
 * for that, with null.
 */
export function typeInPatch(source: string, edit: TextEdit): Typed | null {
    const region = regionOf(source, edit);
    const completed = complete(region);
    if (completed) {
        return { ...completed, isReadable: true };
    }
    const { from, text, to } = region.edit;
    const isPaste = text.length > 1 && /\S/.test(text);
    const isBroken = region.pieces.some(
        ({ end, isBroken: broken, start }) =>
            broken && start < region.end && end > region.start,
    );
    if (isPaste && !isBroken) {
        return null;
    }
    const code = source.slice(region.start, region.end);
    const kept = waysToMake(code, { from, text, to }).find((way) =>
        isClosed(way.text),
    );
    const { caret, text: made } = kept ?? put(code, region.edit);
    return { ...inPlace(region, caret, made), isReadable: false };
}

/** An edit completed so that the statements it is in parse, or null. */
export const completeEdit = (source: string, edit: TextEdit): Guarded | null =>
    complete(regionOf(source, edit));

function regionOf(source: string, { from, text, to }: TextEdit): Region {
    const pieces = piecesOf(source);
    const start = pieces.findLast((piece) => piece.start <= from)?.start ?? 0;
    const end =
        pieces.find((piece) => piece.start > to)?.start ?? source.length;
    const edit = { from: from - start, text, to: to - start };
    return { edit, end, pieces, source, start };
}

const inPlace = (
    { end, source, start }: Region,
    caret: number,
    made: string,
): Guarded => ({
    caret: start + caret,
    text: source.slice(0, start) + made + source.slice(end),
});

function complete(region: Region): Guarded | null {
    const { edit, end, pieces, source, start } = region;
    const { from, text, to } = edit;
    const code = source.slice(start, end);
    const wereBroken = pieces.filter(({ isBroken }) => isBroken).length;
    // Neither end of the part that changes may join what is beside it.
    const fits = (attempt: string) => {
        if (!parses(attempt)) {
            return false;
        }
        const made = inPlace(region, 0, attempt).text;
        const edges = [start, start + attempt.length];
        const after = piecesOf(made);
        const broken = after.filter(({ isBroken }) => isBroken);
        return (
            broken.length <= wereBroken &&
            broken.every((p) => p.end <= edges[0] || p.start >= edges[1]) &&
            !after.some((p) => edges.some((at) => p.start < at && at < p.end))
        );
    };
    const isQuestion = text === '?' && from === to && isCode(code, from);
    const ways = [...waysToDeclare(code, edit), ...waysToEdit(code, edit)];
    const accept = (caret: number, attempt: string) =>
        fits(attempt) ? inPlace(region, caret, attempt) : null;
    for (const fill of isQuestion ? FILLS.toReversed() : FILLS) {
        for (const { caret, text: way } of ways) {
            const made = accept(caret, insert(way, caret, fill));
            if (made) {
                return made;
            }
        }
    }
    // A mark such as `=>` may still lack what comes after it.
    for (const { caret, text: way } of ways) {
        const mark = markAround(way, caret);
        const made = mark && accept(caret, insert(way, mark.end, '_'));
        if (made) {
            return made;
        }
    }
    return null;
}

const insert = (source: string, at: number, text: string) =>
    source.slice(0, at) + text + source.slice(at);

/** A space after a declaration word asks for its name and value. */
function waysToDeclare(
    source: string,
    { from, text, to }: TextEdit,
): Guarded[] {
    const isWord = /(?:^|[\s;{])(?:const|let|var)$/.test(source.slice(0, from));
    const rest = source.slice(to);
    if (text !== ' ' || from !== to || !isWord || !/^_?(?:\s|$)/.test(rest)) {
        return [];
    }
    return [
        {
            caret: from + 1,
            text: `${source.slice(0, from)} _ = _${rest.replace(/^_?(?: = _)?/, '')}`,
        },
    ];
}

/** A statement, or text that does not parse up to the next one that does. */
export interface Piece {
    readonly start: number;
    readonly end: number;
    readonly isBroken: boolean;
}

/** The statements of a patch, in order. */
export function piecesOf(source: string): readonly Piece[] {
    const { broken, program } = parseShoreline(source, { cache: false });
    const unread = broken.map(({ end, start }) => ({
        end: start + source.slice(start, end).trimEnd().length,
        isBroken: true,
        start,
    }));
    const read = program.body
        .filter(
            ({ start }) =>
                !broken.some((text) => text.start <= start && start < text.end),
        )
        .map(({ end, start }) => ({ end, isBroken: false, start }));
    return [...unread, ...read].sort((a, b) => a.start - b.start);
}

/** Whether a patch has no syntax error. */
export const parses = (source: string): boolean =>
    !parseShoreline(source, { cache: false }).recovered;
