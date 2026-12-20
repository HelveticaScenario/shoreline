import { useState } from 'react';
import type { editor } from 'monaco-editor';
import electronAPI from '../electronAPI';
import { type Monaco, useCustomMonaco } from '../hooks/useCustomMonaco';
import {
    activeSessionBufferPath,
    getSessionBridgeState,
    subscribeSessionBridge,
} from '../session/sessionBridge';
import type { EditorBuffer } from '../types/editor';
import { formatTime } from '../../shared/historyFormat';
import {
    closePatchPreview,
    type NodePreview,
    usePatchPreview,
} from './patchPreviewStore';
import { pullSlot } from './pullSlot';
import { PullZones, pullClaimNote } from './PullZones';
import {
    type DiffAttachment,
    ReadOnlyDiffOverlay,
    ReadOnlyHint,
    useShownModel,
} from './ReadOnlyDiffOverlay';
import { restoreNode } from './restoreNode';
import { AuditionButton } from './AuditionButton';
import { RowSummary } from './RowSummary';
import './HistoryPanel.css';
import './HistoryPreview.css';

const kindWord = (preview: NodePreview): string =>
    preview.row.kind === 'update'
        ? 'Update'
        : preview.row.stash
          ? 'Unsaved edits'
          : 'Save';

/** A Pull zone above each slot of the node that differs from the buffer. */
function pullZones(
    ed: editor.IStandaloneCodeEditor,
    { filePath, text }: NodePreview,
    liveModel: editor.ITextModel,
): DiffAttachment {
    const zones = new PullZones(ed, {
        claimNote: (slot) => {
            const relPath = activeSessionBufferPath(filePath);
            return relPath === null
                ? null
                : pullClaimNote(
                      getSessionBridgeState().snapshot,
                      relPath,
                      slot,
                  );
        },
        pull: (slotId) => pullSlot(liveModel, text, slotId),
    });
    const claims = subscribeSessionBridge(() => zones.refreshTitles());
    return {
        dispose: () => {
            claims();
            zones.dispose();
        },
        show: (highlights) => zones.show(highlights.differing),
    };
}

function NodeOverlay({
    preview,
    monaco,
    liveEditor,
    liveModel,
    savedText,
}: {
    preview: NodePreview;
    monaco: Monaco;
    liveEditor: editor.IStandaloneCodeEditor;
    liveModel: editor.ITextModel;
    savedText: string | null;
}) {
    const [restoring, setRestoring] = useState(false);
    const close = () => {
        closePatchPreview();
        liveEditor.focus();
    };
    const restore = () => {
        setRestoring(true);
        restoreNode({
            api: electronAPI.history,
            filePath: preview.filePath,
            id: preview.row.id,
            model: liveModel,
            savedText,
        })
            .then(close)
            .catch((error: unknown) => {
                console.error('Failed to restore the history node:', error);
                setRestoring(false);
            });
    };

    const { row } = preview;
    return (
        <ReadOnlyDiffOverlay
            label="History preview"
            monaco={monaco}
            liveModel={liveModel}
            text={preview.text}
            against={null}
            attach={(ed) => pullZones(ed, preview, liveModel)}
            onClose={close}
            banner={
                <>
                    <div className="patch-preview-title">
                        <span className="patch-preview-kind">
                            {kindWord(preview)}
                        </span>
                        <span>{formatTime(row.ts)}</span>
                        {row.by && (
                            <span className="history-row-by">{row.by}</span>
                        )}
                        <ReadOnlyHint />
                    </div>
                    <RowSummary row={row} />
                </>
            }
            actions={
                <>
                    <AuditionButton
                        filePath={preview.filePath}
                        row={row}
                        labelled
                    />
                    {!preview.guest && (
                        <button
                            className="history-preview-restore"
                            disabled={restoring}
                            title="Load this version into the buffer; the next update branches from it"
                            onClick={restore}
                        >
                            Restore
                        </button>
                    )}
                </>
            }
        />
    );
}

/**
 * The history node the History panel opened, read-only over the editor pane
 * with its differences from the live buffer marked. The live editor, its
 * model, scopes and runs stay as they are underneath; the preview closes
 * when the editor shows another buffer.
 */
export function HistoryPreview({
    liveEditor,
    buffers,
}: {
    liveEditor: editor.IStandaloneCodeEditor | null;
    buffers: readonly EditorBuffer[];
}) {
    const shown = usePatchPreview();
    const preview = shown?.kind === 'node' ? shown : null;
    const monaco = useCustomMonaco();
    const liveModel = useShownModel(
        liveEditor,
        monaco,
        preview?.filePath ?? null,
    );
    if (!preview || !monaco || !liveEditor || !liveModel) {
        return null;
    }
    const buffer = buffers.find(
        (b) => b.kind === 'file' && b.filePath === preview.filePath,
    );
    return (
        <NodeOverlay
            key={`${preview.filePath}\0${preview.row.id}`}
            preview={preview}
            monaco={monaco}
            liveEditor={liveEditor}
            liveModel={liveModel}
            savedText={buffer?.kind === 'file' ? buffer.savedContent : null}
        />
    );
}
