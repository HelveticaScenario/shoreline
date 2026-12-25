/** Between Monaco's 1-based positions and LSP's 0-based ones. */
import type { IPosition, IRange } from 'monaco-editor';
import type { SourceSpan } from '@shoreline/lang';

interface LspPosition {
    line: number;
    character: number;
}

export function toMonacoPosition({ character, line }: LspPosition): IPosition {
    return { column: character + 1, lineNumber: line + 1 };
}

export function toLspPosition({ column, lineNumber }: IPosition): LspPosition {
    return { character: column - 1, line: lineNumber - 1 };
}

export function toMonacoRange(range: {
    start: LspPosition;
    end: LspPosition;
}): IRange {
    return rangeBetween(
        toMonacoPosition(range.start),
        toMonacoPosition(range.end),
    );
}

export function toMonacoEdit({
    newText,
    range,
}: {
    newText: string;
    range: { start: LspPosition; end: LspPosition };
}): { range: IRange; text: string } {
    return { range: toMonacoRange(range), text: newText };
}

export function rangeOfSpan(
    model: { getPositionAt(offset: number): IPosition },
    { end, start }: SourceSpan,
): IRange {
    return rangeBetween(model.getPositionAt(start), model.getPositionAt(end));
}

function rangeBetween(start: IPosition, end: IPosition): IRange {
    return {
        endColumn: end.column,
        endLineNumber: end.lineNumber,
        startColumn: start.column,
        startLineNumber: start.lineNumber,
    };
}
