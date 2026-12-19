import type { editor } from 'monaco-editor';
import { quoteFreely } from '@shoreline/lang';
import type { HistoryRow } from '../../shared/historyTypes';
import { applyAsOneUndoStep } from '../history/applyAsOneUndoStep';

/** The drag data of a History row or a scene pad: the scene name, else the node id. */
export const CUE_DRAG_TYPE = 'application/x-shoreline-cue';

/** How many bars a dropped cue plays; the user edits it in place. */
const DROPPED_BARS = 8;

/** What a cue of History row `row` names: its scene, else its node. */
export const cueRefOf = (row: HistoryRow): string => row.scenes[0] ?? row.id;

/** Makes a drag carry `ref`, which a drop on the song pane cues. */
export function setCueDragData(data: DataTransfer, ref: string): void {
    data.setData(CUE_DRAG_TYPE, ref);
    data.effectAllowed = 'copy';
}

/** The statement a drop of `ref` inserts. */
export const cueStatement = (ref: string): string =>
    `await cue(${quoteFreely(ref, "'")}, { bars: ${DROPPED_BARS} });`;

const indentOf = (line: string) => /^\s*/.exec(line)?.[0] ?? '';

/** One step of indentation in `model`. */
function indentUnit(model: editor.ITextModel): string {
    const { indentSize, insertSpaces, tabSize } = model.getOptions();
    return insertSpaces
        ? ' '.repeat(typeof indentSize === 'number' ? indentSize : tabSize)
        : '\t';
}

/**
 * The indentation of a statement on line `lineNumber`: that of the first
 * line from there with code, one step in when it closes a block, or of the
 * last line with code, one step in when it opens one.
 */
function indentAt(model: editor.ITextModel, lineNumber: number): string {
    const count = model.getLineCount();
    for (let n = lineNumber; n <= count; n++) {
        const line = model.getLineContent(n);
        if (line.trim() !== '') {
            return /^\s*[}\])]/.test(line)
                ? indentOf(line) + indentUnit(model)
                : indentOf(line);
        }
    }
    for (let n = Math.min(lineNumber, count); n >= 1; n--) {
        const line = model.getLineContent(n);
        if (line.trim() !== '') {
            return /[{[(]\s*$/.test(line)
                ? indentOf(line) + indentUnit(model)
                : indentOf(line);
        }
    }
    return '';
}

/**
 * Inserts a cue of `ref` at line `lineNumber` of `model` as one undo step:
 * into the line when it is blank, else as a line of its own before it, at
 * the indentation of the code around it. Returns where the statement ends.
 */
export function insertCue(
    model: editor.ITextModel,
    lineNumber: number,
    ref: string,
): { lineNumber: number; column: number } {
    const line = Math.min(Math.max(lineNumber, 1), model.getLineCount());
    const blank = model.getLineContent(line).trim() === '';
    const statement = indentAt(model, line) + cueStatement(ref);
    const range = {
        endColumn: blank ? model.getLineMaxColumn(line) : 1,
        endLineNumber: line,
        startColumn: 1,
        startLineNumber: line,
    };
    applyAsOneUndoStep(model, [
        { range, text: blank ? statement : `${statement}${model.getEOL()}` },
    ]);
    return { column: statement.length + 1, lineNumber: line };
}

const carriesCue = (event: DragEvent) =>
    event.dataTransfer?.types.includes(CUE_DRAG_TYPE) ?? false;

/**
 * Takes drops of History rows and scene pads on `host`, around song editor
 * `ed`: each inserts a cue of its ref at the line under the pointer. The
 * editor's own drop handling never sees them. Returns the teardown.
 */
export function bindSongDrop(
    host: HTMLElement,
    ed: editor.IStandaloneCodeEditor,
): () => void {
    const over = (event: DragEvent) => {
        if (carriesCue(event)) {
            event.preventDefault();
            event.stopPropagation();
            if (event.dataTransfer) {
                event.dataTransfer.dropEffect = 'copy';
            }
        }
    };
    const drop = (event: DragEvent) => {
        const ref = event.dataTransfer?.getData(CUE_DRAG_TYPE) ?? '';
        const model = ed.getModel();
        if (!carriesCue(event)) {
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        if (ref === '' || model === null) {
            return;
        }
        const target = ed.getTargetAtClientPoint(event.clientX, event.clientY);
        const end = insertCue(
            model,
            target?.position?.lineNumber ?? model.getLineCount(),
            ref,
        );
        ed.setPosition(end);
        ed.focus();
    };
    host.addEventListener('dragenter', over, true);
    host.addEventListener('dragover', over, true);
    host.addEventListener('drop', drop, true);
    return () => {
        host.removeEventListener('dragenter', over, true);
        host.removeEventListener('dragover', over, true);
        host.removeEventListener('drop', drop, true);
    };
}
