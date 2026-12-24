import { useEffect, useState, useSyncExternalStore } from 'react';
import Editor from '@monaco-editor/react';
import type { editor } from 'monaco-editor';
import { codeStyleFromPrettier } from '@shoreline/lang';
import { useSettings } from '../settings/SettingsContext';
import { useCustomMonaco } from '../hooks/useCustomMonaco';
import { formatPath } from './monaco/monacoHelpers';
import { MONACO_THEME_ID } from './monaco/theme';
import type { ScopeCanvasRegistration } from '../app/scopeCanvases';
import type { ScopeView, VideoPreviewZone } from '../types/editor';
import electronAPI from '../electronAPI';
import { resolvePrettierOptions } from '../../shared/dsl/prettierOptions';
import type { Schemas } from '../../shared/dsl/schemaTypeResolver';
import type { EditorViewStates } from '../app/editorViewStates';
import type { ModelRanges } from '../app/modelAnchors';
import { patchEditorOptions } from './patchEditor/editorOptions';
import { useBufferModels } from './patchEditor/useBufferModels';
import { useSlotDiffHighlights } from './patchEditor/useSlotDiffHighlights';
import { useCodeDecorations } from './patchEditor/useCodeDecorations';
import { useEditorContextKeys } from './patchEditor/useEditorContextKeys';
import { useEditorInstance } from './patchEditor/useEditorInstance';
import { useEditorMouseGestures } from './patchEditor/useEditorMouseGestures';
import { useEditorViewZones } from './patchEditor/useEditorViewZones';
import { useMonacoRegistrations } from './patchEditor/useMonacoRegistrations';
import { useStructuralEditing } from './patchEditor/useStructuralEditing';
import { PATCH_LANGUAGE } from './monaco/patchLanguage';
import {
    activeSessionBufferPath,
    subscribeSessionBridge,
} from '../session/sessionBridge';
import { useSessionEditorSync } from '../session/useSessionEditorSync';

export interface PatchEditorProps {
    value: string;
    currentFile?: string;
    /** Every buffer's cursor and scroll, restored when the editor shows it. */
    viewStates: EditorViewStates;
    /** Ids of every open buffer; models of buffers not listed are disposed. */
    openFiles: string[];
    onChange: (value: string) => void;
    /** Called with the editor as it mounts and with null as it goes away (the
     *  last buffer closed), from inside Monaco's own callbacks, so what it
     *  stores is readable before the next render. The editor keeps the
     *  function it mounted with, so it must not read values that change
     *  between renders. */
    onEditorChange: (editor: editor.IStandaloneCodeEditor | null) => void;
    scopeViews?: ScopeView[];
    /** Tracked decoration collection whose ranges correspond 1:1 with scopeViews. */
    scopeDecorations?: ModelRanges | null;
    onRegisterScopeCanvas?: (
        key: string,
        registration: ScopeCanvasRegistration,
    ) => void;
    onUnregisterScopeCanvas?: (key: string) => void;
    runningBufferId?: string | null;
    /** `$v.preview` panels, anchored by `videoPreviewDecorations`. */
    videoPreviewZones?: VideoPreviewZone[];
    videoPreviewDecorations?: ModelRanges | null;
    /** Called when a multiplayer Yjs delta updates any workspace buffer. */
    onRemoteBufferContent?: (absPath: string, content: string) => void;
}

const NO_SCOPE_VIEWS: ScopeView[] = [];
const NO_VIDEO_PREVIEW_ZONES: VideoPreviewZone[] = [];

export function MonacoPatchEditor({
    value,
    currentFile,
    viewStates,
    openFiles,
    onChange,
    onEditorChange,
    scopeViews = NO_SCOPE_VIEWS,
    scopeDecorations = null,
    onRegisterScopeCanvas,
    onUnregisterScopeCanvas,
    runningBufferId,
    videoPreviewZones = NO_VIDEO_PREVIEW_ZONES,
    videoPreviewDecorations = null,
    onRemoteBufferContent,
}: PatchEditorProps) {
    const [schemas, setSchemas] = useState<Schemas>([]);
    useEffect(() => {
        electronAPI.getSchemas().then(setSchemas).catch(console.error);
    }, []);

    const monaco = useCustomMonaco();
    const { editor, handleMount } = useEditorInstance(onEditorChange);

    const {
        cursorStyle,
        font,
        fontLigatures,
        fontSize,
        prettierConfig,
        structuralEditing,
    } = useSettings();
    // A shared buffer always parses, so that nobody's typing gets in the way of
    // what the others do.
    const isShared = useSyncExternalStore(
        subscribeSessionBridge,
        () => activeSessionBufferPath(currentFile) !== null,
    );
    const isStructural = structuralEditing || isShared;
    const codeStyle = codeStyleFromPrettier(
        resolvePrettierOptions(prettierConfig),
    );

    useMonacoRegistrations({
        monaco,
        schemas,
    });
    // Before useBufferModels: a buffer's view zones are in place when its
    // view state is restored, so the restored scroll position counts them.
    useEditorViewZones({
        codeStyle,
        currentFile,
        editor,
        monaco,
        onRegisterScopeCanvas,
        onUnregisterScopeCanvas,
        scopeDecorations,
        scopeViews,
        videoPreviewDecorations,
        videoPreviewZones,
    });
    const { handleEditorChange, isWriting, noteModelSynced } = useBufferModels({
        currentFile,
        editor,
        monaco,
        onChange,
        openFiles,
        tabSize: codeStyle.tabWidth,
        value,
        viewStates,
    });
    useSessionEditorSync({
        editor,
        monaco,
        onModelSynced: noteModelSynced,
        onRemoteBufferContent,
        openFiles,
    });
    useStructuralEditing({
        editor,
        enabled: isStructural,
        isWriting,
        monaco,
    });
    useSlotDiffHighlights({ editor, monaco });
    useCodeDecorations({ editor, monaco, runningBufferId });
    useEditorContextKeys(editor);
    useEditorMouseGestures({
        codeStyle,
        dslReady: monaco !== null && schemas.length > 0,
        editor,
    });

    // Its own statement, so the object changes only with the settings:
    // the Editor wrapper calls `updateOptions` for each new one.
    const options = patchEditorOptions({
        cursorStyle,
        font,
        fontLigatures,
        fontSize,
        structuralEditing: isStructural,
    });

    return (
        <div className="patch-editor" style={{ height: '100%' }}>
            {currentFile && (
                <Editor
                    height="100%"
                    path={formatPath(currentFile)}
                    language={
                        currentFile.endsWith('.json') ? 'json' : PATCH_LANGUAGE
                    }
                    theme={MONACO_THEME_ID}
                    defaultValue={value}
                    onChange={handleEditorChange}
                    onMount={handleMount}
                    keepCurrentModel
                    saveViewState={false}
                    options={options}
                />
            )}
        </div>
    );
}
