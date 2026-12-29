import { type CodePiece, codePieces, pieceAt } from '../codePieces';
import { type EditedText, offsetAfter, type SourceEdit } from '../textEdit';
import type { UndoneChar, Version } from './undoneText';

/**
 * Has braces be around the entries from one piece to another. Those of options
 * that are right beside them reach around them too.
 */
function bracesAround(
    source: string,
    pieces: readonly CodePiece[],
    first: number,
    last: number,
): SourceEdit[] {
    const isCode = ({ text }: CodePiece) => text !== ',';
    const before = pieces.slice(0, first).findLast(isCode);
    const after = pieces.slice(last + 1).find(isCode);
    const { start } = pieces[first];
    const { end } = pieces[last];
    if (before && pieces[before.closes ?? -1]?.opens === '{') {
        const { length } = source.slice(0, before.start).replace(/[ \t]+$/, '');
        return [
            { end: before.end, start: length, text: '' },
            { end, start: end, text: ' }' },
        ];
    }
    const open = { end: start, start, text: '{ ' };
    if (after?.opens === '{') {
        const { length } = /^[ \t]*/.exec(source.slice(after.end))![0];
        return [
            open,
            { end: after.end + length, start: after.start, text: '' },
        ];
    }
    return [open, { end, start: end, text: ' }' }];
}

/** Braces for options that come back where the ones they were in are gone. */
export function bracesFor(
    joined: EditedText,
    chars: readonly UndoneChar[],
    next: Version,
    before: Version,
): SourceEdit[] {
    const { pieces } = codePieces(joined.text);
    const { pieces: olds } = codePieces(before.text);
    const { pieces: news } = codePieces(next.text);
    const edits: SourceEdit[] = [];
    for (let from = 0; from < next.at.length; from++) {
        let to = from;
        while (to < next.at.length && !chars[next.at[to]].is) {
            to++;
        }
        if (to === from) {
            continue;
        }
        // What is in a comment is no code of theirs.
        const code = news
            .slice(pieceAt(news, from), pieceAt(news, to - 1) + 1)
            .filter(({ start, text }) => start < to && text !== ',');
        const ends = [code.at(0), code.at(-1)].flatMap((piece, i) => {
            const at = piece && (i === 0 ? piece.start : piece.end - 1);
            return at === undefined || at < from || to <= at
                ? []
                : [
                      {
                          is: pieces[
                              pieceAt(
                                  pieces,
                                  offsetAfter(joined.edits, at) ?? -1,
                              )
                          ],
                          was: olds[
                              pieceAt(olds, before.at.indexOf(next.at[at]))
                          ],
                      },
                  ];
        });
        const isLoose = ends.every(
            ({ is, was }) => is?.list === '(' && was?.list === '{',
        );
        const prior = olds[olds.indexOf(ends[0]?.was) - 1];
        if (ends.length === 2 && isLoose && /^[{,]$/.test(prior?.text)) {
            const [first, last] = ends.map(({ is }) => pieces.indexOf(is));
            edits.push(...bracesAround(joined.text, pieces, first, last));
        }
        from = to;
    }
    return edits;
}
