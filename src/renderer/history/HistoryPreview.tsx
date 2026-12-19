import { createFacetParamResolver } from '@shoreline/lang';
import { X } from 'lucide-react';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { editor } from 'monaco-editor';
import { useModuleSchemas } from '../app/moduleSchemasStore';
import {
    acquireExampleModel,
    releaseExampleModel,
} from '../components/monaco/exampleModels';
import { formatPath } from '../components/monaco/monacoHelpers';
import { MONACO_THEME_ID } from '../components/monaco/theme';
import { patchEditorOptions } from '../components/patchEditor/editorOptions';
import electronAPI from '../electronAPI';
import { type Monaco, useCustomMonaco } from '../hooks/useCustomMonaco';
import { useClosePanel } from '../keybindings/surfaceCommands';
import {
    activeSessionBufferPath,
    getSessionBridgeState,
    subscribeSessionBridge,
} from '../session/sessionBridge';
import { useSettings } from '../settings/SettingsContext';
import type { EditorBuffer } from '../types/editor';
import { formatTime } from '../../shared/historyFormat';
import {
    previewDecorations,
    previewHighlights,
} from './historyPreviewDecorations';
import {
    closeHistoryPreview,
    type HistoryPreviewState,
    useHistoryPreview,
} from './historyPreviewStore';
import { pullSlot } from './pullSlot';
import { PullZones, pullClaimNote } from './PullZones';
import { restoreNode } from './restoreNode';
import { AuditionButton } from './AuditionButton';
import { RowSummary } from './RowSummary';
import '../components/patchEditor/slotDiffHighlights.css';
import './HistoryPanel.css';
import './HistoryPreview.css';

/** The live buffer's edits re-diff the preview once typing pauses. */
const REDIFF_DEBOUNCE_MS = 150;

const kindWord = (preview: HistoryPreviewState): string =>
    preview.row.kind === 'update'
        ? 'Update'
        : preview.row.stash
          ? 'Unsaved edits'
          : 'Save';

function PreviewOverlay({
    preview,
    monaco,
    liveEditor,
    liveModel,
    savedText,
}: {
    preview: HistoryPreviewState;
    monaco: Monaco;
    liveEditor: editor.IStandaloneCodeEditor;
    liveModel: editor.ITextModel;
    savedText: string | null;
}) {
    const hostRef = useRef<HTMLDivElement>(null);
    const { cursorStyle, font, fontLigatures, fontSize } = useSettings();
    const schemas = useModuleSchemas();
    const [restoring, setRestoring] = useState(false);

    const close = () => {
        closeHistoryPreview();
        liveEditor.focus();
    };
    useClosePanel(true, close);

    const { filePath, text } = preview;
    useEffect(() => {
        const host = hostRef.current;
        if (!host) {
            return;
        }
        const model = acquireExampleModel(monaco, text);
        const ed = monaco.editor.create(host, {
            ...patchEditorOptions({
                cursorStyle,
                font,
                fontLigatures,
                fontSize,
            }),
            domReadOnly: true,
            model,
            readOnly: true,
            theme: MONACO_THEME_ID,
        });
        const decorations = ed.createDecorationsCollection([]);
        const resolver =
            schemas.length > 0 ? createFacetParamResolver(schemas) : undefined;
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
        const diff = () => {
            const highlights = previewHighlights(
                liveModel.getValue(),
                text,
                resolver,
            );
            decorations.set(previewDecorations(monaco, highlights));
            zones.show(highlights.differing);
        };
        diff();
        const claims = subscribeSessionBridge(() => zones.refreshTitles());
        let timer: ReturnType<typeof setTimeout> | undefined;
        const liveEdits = liveModel.onDidChangeContent(() => {
            clearTimeout(timer);
            timer = setTimeout(diff, REDIFF_DEBOUNCE_MS);
        });
        ed.focus();
        return () => {
            clearTimeout(timer);
            liveEdits.dispose();
            claims();
            zones.dispose();
            ed.dispose();
            releaseExampleModel(text);
        };
    }, [
        monaco,
        filePath,
        text,
        liveModel,
        schemas,
        cursorStyle,
        font,
        fontLigatures,
        fontSize,
    ]);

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
        <div className="history-preview" aria-label="History preview">
            <div className="history-preview-banner">
                <div className="history-preview-title">
                    <span className="history-preview-kind">
                        {kindWord(preview)}
                    </span>
                    <span>{formatTime(row.ts)}</span>
                    {row.by && <span className="history-row-by">{row.by}</span>}
                    <span className="history-preview-hint">
                        Read-only · Esc returns to the buffer
                    </span>
                </div>
                <RowSummary row={row} />
                <div className="history-preview-actions">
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
                    <button
                        className="history-preview-close"
                        aria-label="Close preview"
                        onClick={close}
                    >
                        <X size={14} aria-hidden />
                    </button>
                </div>
            </div>
            <div className="history-preview-editor" ref={hostRef} />
        </div>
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
    const preview = useHistoryPreview();
    const monaco = useCustomMonaco();
    const liveModel = useSyncExternalStore(
        (onSwap) => {
            const swap = liveEditor?.onDidChangeModel(onSwap);
            return () => swap?.dispose();
        },
        () => liveEditor?.getModel() ?? null,
    );

    const shownUri =
        preview && monaco
            ? monaco.Uri.parse(formatPath(preview.filePath)).toString()
            : null;
    const showsFile =
        shownUri !== null && liveModel?.uri.toString() === shownUri;
    useEffect(() => {
        if (shownUri !== null && liveModel !== null && !showsFile) {
            closeHistoryPreview();
        }
    }, [shownUri, liveModel, showsFile]);

    if (!showsFile || !preview || !monaco || !liveEditor || !liveModel) {
        return null;
    }
    const buffer = buffers.find(
        (b) => b.kind === 'file' && b.filePath === preview.filePath,
    );
    return (
        <PreviewOverlay
            key={`${preview.filePath}\0${preview.row.id}`}
            preview={preview}
            monaco={monaco}
            liveEditor={liveEditor}
            liveModel={liveModel}
            savedText={buffer?.kind === 'file' ? buffer.savedContent : null}
        />
    );
}
