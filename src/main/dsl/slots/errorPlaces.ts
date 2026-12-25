import {
    LineIndex,
    type PatchDocumentTree,
    type SourceSpan,
} from '@shoreline/lang';
import { lineSuffix } from '../captureSourceLocation';
import { buildOffsetMapper } from './offsetMapper';

/** A line that a run's error names, and the text around its number. */
const NAMED_LINE = / at line (\d+)| ?\(line (\d+)\)/g;

/**
 * Names the lines of errors in the patch `ran` as lines of `editor`: that of
 * the failing text or, where the editor's differs, of the statement it is in.
 * An error in a statement the editor lacks names no line.
 */
export function errorPlaces(ran: PatchDocumentTree, editor: PatchDocumentTree) {
    const { mapOffset } = buildOffsetMapper(ran, editor);
    const ranLines = new LineIndex(ran.source);
    const editorLines = new LineIndex(editor.source);

    const lineOf = ({ end, start }: SourceSpan): number | null => {
        if (ran.source === editor.source) {
            return editorLines.positionAt(start).line + 1;
        }
        for (let offset = start; offset <= end; offset++) {
            const mapped = mapOffset(offset);
            if (mapped !== null) {
                return editorLines.positionAt(mapped).line + 1;
            }
        }
        const slot = ran.slots.find(
            ({ span }) => span.start <= end && start <= span.end,
        );
        const inEditor = slot && editor.byId.get(slot.id);
        return inEditor
            ? editorLines.positionAt(inEditor.span.start).line + 1
            : null;
    };

    return {
        /** `message` with each line it names as the editor has it. */
        inMessage: (message: string): string =>
            ran.source === editor.source
                ? message
                : message.replace(
                      NAMED_LINE,
                      (
                          named: string,
                          atLine: string | undefined,
                          inParens: string | undefined,
                      ) => {
                          const line = Number(atLine ?? inParens) - 1;
                          const found = lineOf({
                              end: ranLines.offsetAt(line, Infinity),
                              start: ranLines.offsetAt(line, 0),
                          });
                          return found === null
                              ? ''
                              : named.replace(/\d+/, String(found));
                      },
                  ),
        /** The ` (line N)` of an error at `span` of what ran. */
        suffixAt: (span: SourceSpan): string => {
            const line = lineOf(span);
            return line === null ? '' : lineSuffix({ line });
        },
    };
}
