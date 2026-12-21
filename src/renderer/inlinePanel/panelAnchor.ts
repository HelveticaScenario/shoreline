import type { editor } from 'monaco-editor';
import { encodeSessionRelPos } from '../session/sessionEditorBinding';
import type {
    PanelContext,
    SessionPanelAnchor,
    WritablePanel,
} from './codeWriter';

/** The offset of the panel's call, or null when its anchor is gone. */
export function callAnchor<P extends WritablePanel>(
    ctx: PanelContext<P>,
    panel: P,
    model: editor.ITextModel,
): number | null {
    const range = ctx.setup?.decorations?.getRange(panel.index);
    return range && !range.isEmpty()
        ? model.getOffsetAt(range.getStartPosition())
        : null;
}

/** The panel's call in `bufferPath`, with a relative position that follows remote edits. */
export function sessionAnchor<P extends WritablePanel>(
    ctx: PanelContext<P>,
    panel: P,
    bufferPath: string,
): SessionPanelAnchor | null {
    const model = ctx.setup?.model;
    if (!model || model.isDisposed()) {
        return null;
    }
    const anchorOffset = callAnchor(ctx, panel, model);
    if (anchorOffset === null) {
        return null;
    }
    return {
        anchorOffset,
        anchorRelPos: encodeSessionRelPos(bufferPath, anchorOffset),
        bufferPath,
    };
}
