import type { Position, Range } from 'vscode-languageserver-protocol';
import { LineIndex } from '@shoreline/lang';

/** A range around any whole patch. */
export const EVERYTHING: Range = {
    end: { character: 0, line: 100_000 },
    start: { character: 0, line: 0 },
};

/** The text of `marked` without its `|`, which is where the cursor is. */
export function atCursor(marked: string): { text: string; position: Position } {
    const offset = marked.indexOf('|');
    if (offset < 0) {
        throw new Error(`No cursor in ${marked}`);
    }
    const text = marked.slice(0, offset) + marked.slice(offset + 1);
    return { position: new LineIndex(text).positionAt(offset), text };
}

/** `text` with the cursor at `offset`. */
export function cursorAt(text: string, offset: number): string {
    return `${text.slice(0, offset)}|${text.slice(offset)}`;
}

/** The text that `range` covers. */
export function textAt(text: string, { end, start }: Range): string {
    const lines = new LineIndex(text);
    return text.slice(
        lines.offsetAt(start.line, start.character),
        lines.offsetAt(end.line, end.character),
    );
}

/** `range` as `line:character text`, with the text it covers. */
export function shown(text: string, range: Range): string {
    const { character, line } = range.start;
    return `${line}:${character} ${textAt(text, range)}`;
}
