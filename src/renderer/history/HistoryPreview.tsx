import { createFacetParamResolver } from '@shoreline/lang';
import { X } from 'lucide-react';
import {
    useEffect,
    useEffectEvent,
    useRef,
    useState,
    useSyncExternalStore,
} from 'react';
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
import { useSettings } from '../settings/SettingsContext';
import { formatTime } from './historyFormat';
import {
    firstChangedLine,
    previewDecorations,
    previewHighlights,
} from './historyPreviewDecorations';
import {
    closeHistoryPreview,
    type HistoryPreviewState,
    useHistoryPreview,
} from './historyPreviewStore';
import { restoreNode } from './restoreNode';
import { RowSummary } from './RowSummary';
import '../components/patchEditor/slotDiffHighlights.css';
import './HistoryPanel.css';
import './HistoryPreview.css';

/** The live buffer's edits re-diff the preview once typing pauses. */
const REDIFF_DEBOUNCE_MS = 150;

/** Lines left in view above the first change as a preview opens. */
const LINES_ABOVE_CHANGE = 3;

const SHARED_RESTORE_WARNING =
    "Restore this for everyone? It replaces all the code in the shared buffer, including other players' edits that haven't played yet. Undo brings it back.";

const UNPLAYED_RESTORE_WARNING =
    "Replace edits you haven't played? History keeps only what has played. Undo brings them back.";

function PreviewOverlay({
    preview,
    monaco,
    liveEditor,
    liveModel,
    shared,
    guest,
}: {
    preview: HistoryPreviewState;
    monaco: Monaco;
    liveEditor: editor.IStandaloneCodeEditor;
    liveModel: editor.ITextModel;
    shared: boolean;
    guest: boolean;
}) {
    const hostRef = useRef<HTMLDivElement>(null);
    const editorRef = useRef<editor.IStandaloneCodeEditor>(null);
    const { cursorStyle, font, fontLigatures, fontSize } = useSettings();
    const schemas = useModuleSchemas();
    const [restoring, setRestoring] = useState(false);

    const close = () => {
        closeHistoryPreview();
        liveEditor.focus();
    };
    useClosePanel(true, close);
    // Whatever takes the focus to the live editor, such as a jump to a
    // control's code, is about code the preview covers.
    useEffect(() => {
        const focused = liveEditor.onDidFocusEditorText(closeHistoryPreview);
        return () => focused.dispose();
    }, [liveEditor]);

    const { text } = preview;
    const appearance = patchEditorOptions({
        cursorStyle,
        font,
        fontLigatures,
        fontSize,
    });
    const initialOptions = useEffectEvent(() => appearance);
    useEffect(() => {
        const host = hostRef.current;
        if (!host) {
            return;
        }
        const model = acquireExampleModel(monaco, text);
        const ed = monaco.editor.create(host, {
            ...initialOptions(),
            domReadOnly: true,
            model,
            readOnly: true,
            theme: MONACO_THEME_ID,
        });
        const decorations = ed.createDecorationsCollection([]);
        const resolver =
            schemas.length > 0 ? createFacetParamResolver(schemas) : undefined;
        const diff = () => {
            const highlights = previewHighlights(
                liveModel.getValue(),
                text,
                resolver,
            );
            decorations.set(previewDecorations(monaco, highlights));
            return firstChangedLine(highlights);
        };
        const changedLine = diff();
        if (changedLine !== null) {
            ed.setPosition({ column: 1, lineNumber: changedLine });
            ed.setScrollTop(
                ed.getTopForLineNumber(
                    Math.max(1, changedLine - LINES_ABOVE_CHANGE),
                ),
            );
        }
        let timer: ReturnType<typeof setTimeout> | undefined;
        const liveEdits = liveModel.onDidChangeContent(() => {
            clearTimeout(timer);
            timer = setTimeout(diff, REDIFF_DEBOUNCE_MS);
        });
        ed.focus();
        editorRef.current = ed;
        return () => {
            clearTimeout(timer);
            liveEdits.dispose();
            ed.dispose();
            releaseExampleModel(text);
        };
    }, [monaco, text, liveModel, schemas]);
    useEffect(() => {
        editorRef.current?.updateOptions(appearance);
    }, [appearance]);

    /** Whether the live buffer's code may go: the user is asked when history lacks it. */
    const mayReplace = async (): Promise<boolean> => {
        const replaced = liveModel.getValue();
        if (replaced === text) {
            return true;
        }
        if (shared) {
            return window.confirm(SHARED_RESTORE_WARNING);
        }
        return (
            (await electronAPI.history.holds(preview.filePath, replaced)) ||
            window.confirm(UNPLAYED_RESTORE_WARNING)
        );
    };

    const restore = async () => {
        setRestoring(true);
        try {
            if (await mayReplace()) {
                await restoreNode({
                    api: electronAPI.history,
                    filePath: preview.filePath,
                    id: preview.row.id,
                    model: liveModel,
                });
                close();
                return;
            }
        } catch (error) {
            console.error('Failed to restore the history update:', error);
        }
        setRestoring(false);
    };

    const { row } = preview;
    return (
        <div className="history-preview" aria-label="History preview">
            <div className="history-preview-banner">
                <div className="history-preview-title">
                    <span className="history-preview-kind">Update</span>
                    <span>{formatTime(row.ts)}</span>
                    {row.by !== undefined && <span>{row.by}</span>}
                    <span className="history-preview-hint">
                        Read-only · Esc returns to the buffer
                    </span>
                </div>
                <RowSummary row={row} />
                <div className="history-preview-actions">
                    {!guest && (
                        <button
                            className="history-preview-restore"
                            disabled={restoring}
                            title="Load this version into the buffer; the next run branches from it"
                            onClick={() => void restore()}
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
 * The update the History panel opened, read-only over the editor pane
 * with its differences from the live buffer marked. The live editor, its
 * model, scopes and runs stay as they are underneath; the preview closes
 * when the editor shows another buffer or takes the focus.
 */
export function HistoryPreview({
    liveEditor,
    shared,
    guest,
}: {
    liveEditor: editor.IStandaloneCodeEditor | null;
    /** Other players edit the live buffer too, so a restore asks first. */
    shared: boolean;
    /** A session guest previews updates but never restores them. */
    guest: boolean;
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
        if (shownUri !== null && !showsFile) {
            closeHistoryPreview();
        }
    }, [shownUri, showsFile]);

    if (!showsFile || !preview || !monaco || !liveEditor || !liveModel) {
        return null;
    }
    return (
        <PreviewOverlay
            key={`${preview.filePath}\0${preview.row.id}`}
            preview={preview}
            monaco={monaco}
            liveEditor={liveEditor}
            liveModel={liveModel}
            shared={shared}
            guest={guest}
        />
    );
}
