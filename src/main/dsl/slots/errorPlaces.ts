import {
    LineIndex,
    type PatchDocumentTree,
    type SourceSpan,
} from '@shoreline/lang';
import { lineSuffix } from '../captureSourceLocation';
import type { LocationFrame } from './locationRemap';
import { buildOffsetMapper } from './offsetMapper';

/** A line that a run's error names, and the text around its number. */
const NAMED_LINE = / at line (\d+)| ?\(line (\d+)\)/g;

/**
 * Names the lines of errors in `frame`'s program as lines of `editor`: that
 * of the failing text or, where the editor's differs, of the statement it is
 * in. An error in a statement the editor lacks names no line.
 */
export function errorPlaces(frame: LocationFrame, editor: PatchDocumentTree) {
    const { mapOffset } = buildOffsetMapper(frame, editor);
    const frameLines = new LineIndex(frame.text);
    const editorLines = new LineIndex(editor.source);

    const lineOf = ({ end, start }: SourceSpan): number | null => {
        if (frame.text === editor.source) {
            return editorLines.positionAt(start).line + 1;
        }
        for (let offset = start; offset <= end; offset++) {
            const mapped = mapOffset(offset);
            if (mapped !== null) {
                return editorLines.positionAt(mapped).line + 1;
            }
        }
        const slot = frame.ranges.find(
            (range) => range.start <= end && start <= range.end,
        );
        const inEditor = slot && editor.byId.get(slot.id);
        return inEditor
            ? editorLines.positionAt(inEditor.span.start).line + 1
            : null;
    };

    return {
        /** `message` with each line it names as the editor has it. */
        inMessage: (message: string): string =>
            frame.text === editor.source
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
                              end: frameLines.offsetAt(line, Infinity),
                              start: frameLines.offsetAt(line, 0),
                          });
                          return found === null
                              ? ''
                              : named.replace(/\d+/, String(found));
                      },
                  ),
        /** The ` (line N)` of an error at `span` of the program. */
        suffixAt: (span: SourceSpan): string => {
            const line = lineOf(span);
            return line === null ? '' : lineSuffix({ line });
        },
    };
}
