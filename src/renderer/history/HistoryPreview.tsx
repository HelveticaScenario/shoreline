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
import { KeyChips } from '../components/KeyChips';
import { createDirtyMarks } from '../components/monaco/dirtyMarks';
import {
    acquireExampleModel,
    releaseExampleModel,
} from '../components/monaco/exampleModels';
import { formatPath } from '../components/monaco/monacoHelpers';
import { MONACO_THEME_ID } from '../components/monaco/theme';
import { patchEditorOptions } from '../components/patchEditor/editorOptions';
import { Banner, Button, IconButton } from '../components/ui';
import electronAPI from '../electronAPI';
import { type Monaco, useCustomMonaco } from '../hooks/useCustomMonaco';
import { useClosePanel } from '../keybindings/surfaceCommands';
import { useCommandBinding } from '../keybindings/useCommandBinding';
import { useSettings } from '../settings/SettingsContext';
import { formatTime } from './historyFormat';
import {
    closeHistoryPreview,
    type HistoryPreviewState,
    useHistoryPreview,
} from './historyPreviewStore';
import { firstChangedLine, previewHighlights } from './previewHighlights';
import { restoreNode } from './restoreNode';
import { RowSummary } from './RowSummary';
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
    const [failed, setFailed] = useState(false);

    const close = () => {
        closeHistoryPreview();
        liveEditor.focus();
    };
    useClosePanel(true, close);
    const closeKey = useCommandBinding('shoreline.closePanel');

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
        const marks = createDirtyMarks(ed, monaco);
        const diff = () => {
            const highlights = previewHighlights(
                liveModel.getValue(),
                text,
                schemas,
            );
            marks.show(highlights);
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

    /** Whether the preview still shows, once an answer arrives. */
    const isShowing = () => hostRef.current !== null;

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
            (isShowing() && window.confirm(UNPLAYED_RESTORE_WARNING))
        );
    };

    const restore = async () => {
        setRestoring(true);
        setFailed(false);
        try {
            if (await mayReplace()) {
                const restored = await restoreNode({
                    api: electronAPI.history,
                    filePath: preview.filePath,
                    id: preview.row.id,
                    isWanted: isShowing,
                    model: liveModel,
                });
                if (restored) {
                    close();
                    return;
                }
                setFailed(true);
            }
        } catch (error) {
            console.error('Failed to restore the history update:', error);
            setFailed(true);
        }
        setRestoring(false);
    };

    const { row } = preview;
    return (
        <section className="history-preview" aria-label="History preview">
            <Banner
                className="history-preview-banner"
                tone={failed ? 'error' : 'info'}
                actions={
                    <>
                        {!guest && (
                            <Button
                                variant="primary-soft"
                                size="xs"
                                disabled={restoring}
                                title="Load this version into the buffer; the next run branches from it"
                                onClick={() => void restore()}
                            >
                                Restore
                            </Button>
                        )}
                        <IconButton aria-label="Close preview" onClick={close}>
                            <X size={14} aria-hidden />
                        </IconButton>
                    </>
                }
            >
                <div className="history-preview-title">
                    <span className="history-preview-kind">Update</span>
                    <span>{formatTime(row.ts)}</span>
                    {row.by !== undefined && <span>{row.by}</span>}
                    {failed ? (
                        <span role="alert">
                            Couldn&apos;t restore this update.
                        </span>
                    ) : (
                        <span className="history-preview-hint">
                            Read-only
                            {closeKey !== undefined && (
                                <>
                                    {' · '}
                                    <KeyChips binding={closeKey} /> returns to
                                    the buffer
                                </>
                            )}
                        </span>
                    )}
                </div>
                <RowSummary row={row} />
            </Banner>
            <div className="history-preview-editor" ref={hostRef} />
        </section>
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
    // Whatever takes the focus to the live editor, such as a jump to a
    // control's code or typing, is about code the preview covers.
    useEffect(() => {
        const focused = liveEditor?.onDidFocusEditorText(closeHistoryPreview);
        return () => focused?.dispose();
    }, [liveEditor]);
    // On joining or leaving a session, an untitled buffer's id names another
    // buffer.
    useEffect(() => closeHistoryPreview, [guest]);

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
