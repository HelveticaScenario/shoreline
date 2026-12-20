import { createFacetParamResolver } from '@shoreline/lang';
import { X } from 'lucide-react';
import {
    type ReactNode,
    useEffect,
    useEffectEvent,
    useRef,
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
import type { Monaco } from '../hooks/useCustomMonaco';
import { useClosePanel } from '../keybindings/surfaceCommands';
import { useSettings } from '../settings/SettingsContext';
import {
    previewDecorations,
    previewHighlights,
    type PreviewHighlights,
} from './historyPreviewDecorations';
import { closePatchPreview } from './patchPreviewStore';
import '../components/patchEditor/slotDiffHighlights.css';
import './ReadOnlyDiffOverlay.css';

/** The live buffer's edits re-diff the preview once typing pauses. */
const REDIFF_DEBOUNCE_MS = 150;

/** What a preview adds to its read-only editor, shown again with each diff. */
export interface DiffAttachment {
    show(highlights: PreviewHighlights): void;
    dispose(): void;
}

/**
 * The model `liveEditor` shows while it shows the file at `filePath`, else
 * null; the preview closes once the editor shows another buffer.
 */
export function useShownModel(
    liveEditor: editor.IStandaloneCodeEditor | null,
    monaco: Monaco | null,
    filePath: string | null,
): editor.ITextModel | null {
    const liveModel = useSyncExternalStore(
        (onSwap) => {
            const swap = liveEditor?.onDidChangeModel(onSwap);
            return () => swap?.dispose();
        },
        () => liveEditor?.getModel() ?? null,
    );
    const shownUri =
        filePath !== null && monaco
            ? monaco.Uri.parse(formatPath(filePath)).toString()
            : null;
    const showsFile =
        shownUri !== null && liveModel?.uri.toString() === shownUri;
    useEffect(() => {
        if (shownUri !== null && liveModel !== null && !showsFile) {
            closePatchPreview();
        }
    }, [shownUri, liveModel, showsFile]);
    return showsFile ? liveModel : null;
}

/**
 * `text` read-only over the patch editor, its differences from `against`
 * marked, or from the live buffer, re-diffed as it changes, without one.
 * Esc and the close button call `onClose`; nothing changes underneath.
 */
export function ReadOnlyDiffOverlay({
    label,
    monaco,
    liveModel,
    text,
    against,
    banner,
    actions,
    attach,
    onClose,
}: {
    /** The overlay's accessible name. */
    label: string;
    monaco: Monaco;
    liveModel: editor.ITextModel;
    text: string;
    against: string | null;
    banner: ReactNode;
    /** Buttons beside the close button. */
    actions?: ReactNode;
    attach?: (ed: editor.IStandaloneCodeEditor) => DiffAttachment;
    onClose: () => void;
}) {
    const hostRef = useRef<HTMLDivElement>(null);
    const { cursorStyle, font, fontLigatures, fontSize } = useSettings();
    const schemas = useModuleSchemas();
    useClosePanel(true, onClose);
    const attachTo = useEffectEvent(
        (ed: editor.IStandaloneCodeEditor) => attach?.(ed) ?? null,
    );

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
        const attached = attachTo(ed);
        const diff = () => {
            const highlights = previewHighlights(
                against ?? liveModel.getValue(),
                text,
                resolver,
            );
            decorations.set(previewDecorations(monaco, highlights));
            attached?.show(highlights);
        };
        diff();
        let timer: ReturnType<typeof setTimeout> | undefined;
        const liveEdits =
            against === null
                ? liveModel.onDidChangeContent(() => {
                      clearTimeout(timer);
                      timer = setTimeout(diff, REDIFF_DEBOUNCE_MS);
                  })
                : null;
        ed.focus();
        return () => {
            clearTimeout(timer);
            liveEdits?.dispose();
            attached?.dispose();
            ed.dispose();
            releaseExampleModel(text);
        };
    }, [
        monaco,
        text,
        against,
        liveModel,
        schemas,
        cursorStyle,
        font,
        fontLigatures,
        fontSize,
    ]);

    return (
        <div className="patch-preview" aria-label={label}>
            <div className="patch-preview-banner">
                {banner}
                <div className="patch-preview-actions">
                    {actions}
                    <button
                        className="patch-preview-close"
                        aria-label="Close preview"
                        onClick={onClose}
                    >
                        <X size={14} aria-hidden />
                    </button>
                </div>
            </div>
            <div className="patch-preview-editor" ref={hostRef} />
        </div>
    );
}

/** The banner's reminder that the preview changes nothing. */
export const ReadOnlyHint = () => (
    <span className="patch-preview-hint">
        Read-only · Esc returns to the buffer
    </span>
);
