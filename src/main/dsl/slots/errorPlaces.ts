import {
    LineIndex,
    pairSlots,
    type PatchDocumentTree,
    type SourceSpan,
} from '@shoreline/lang';
import { lineSuffix } from '../captureSourceLocation';
import { buildOffsetMapper } from './offsetMapper';

/**
 * Names the lines of errors in the patch `ran` as lines of `editor`: that of
 * the failing text or, where the editor's differs, of the statement it is in.
 * An error in a statement the editor lacks names no line.
 */
export function errorPlaces(ran: PatchDocumentTree, editor: PatchDocumentTree) {
    const { mapOffset } = buildOffsetMapper(ran, editor);
    const pairs = pairSlots(ran.slots, editor.slots);
    const ranLines = new LineIndex(ran.source);
    const editorLines = new LineIndex(editor.source);
    const editorLineOf = (offset: number) =>
        editorLines.positionAt(offset).line + 1;

    const lineOf = ({ end, start }: SourceSpan): number | null => {
        if (ran.source === editor.source) {
            return editorLineOf(start);
        }
        for (let offset = start; offset <= end; offset++) {
            const mapped = mapOffset(offset);
            if (mapped !== null) {
                return editorLineOf(mapped);
            }
        }
        const slot = ran.slots.find(
            ({ span }) => span.start <= end && start <= span.end,
        );
        const inEditor = slot && pairs.get(slot);
        return inEditor ? editorLineOf(inEditor.span.start) : null;
    };

    return {
        /** The line to name for `line` of the patch that ran, or null. */
        namedLine: (line: number): number | null =>
            lineOf({
                end: ranLines.offsetAt(line - 1, Infinity),
                start: ranLines.offsetAt(line - 1, 0),
            }),
        /** The ` (line N)` of an error at `span` of what ran. */
        suffixAt: (span: SourceSpan): string => {
            const line = lineOf(span);
            return line === null ? '' : lineSuffix({ line });
        },
    };
}
