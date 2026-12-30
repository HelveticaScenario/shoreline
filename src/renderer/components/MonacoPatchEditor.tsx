import { useEffect, useState } from 'react';
import Editor from '@monaco-editor/react';
import type { editor } from 'monaco-editor';
import { codeStyleFromPrettier } from '@shoreline/lang';
import { useSettings } from '../settings/useSettings';
import { useCustomMonaco } from '../hooks/useCustomMonaco';
import { formatPath } from './monaco/monacoHelpers';
import { MONACO_THEME_ID } from './monaco/theme';
import type { ScopeCanvasRegistration } from '../app/scopeCanvases';
import type { ScopeView, VideoPreviewZone } from '../types/editor';
import electronAPI from '../electronAPI';
import { resolvePrettierOptions } from '../../shared/dsl/prettierOptions';
import type { StepLocations } from '../../shared/ipcTypes';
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
import type { BufferMove } from '../app/bufferState';
import { useMovedModels } from './patchEditor/useMovedModels';
import { useMonacoRegistrations } from './patchEditor/useMonacoRegistrations';
import { bufferLanguage } from './monaco/patchLanguage';
import { useSessionEditorSync } from '../session/useSessionEditorSync';

export interface PatchEditorProps {
    value: string;
    currentFile?: string;
    /** Every buffer's cursor and scroll, restored when the editor shows it. */
    viewStates: EditorViewStates;
    /** Ids of every open buffer; models of buffers not listed are disposed. */
    openFiles: string[];
    /** `BufferState.moves`. */
    bufferMoves: readonly BufferMove[];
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
    /** The buffer whose patch is playing, or null. */
    highlightedBufferId: string | null;
    /** Where that patch's pattern steps are written. */
    stepLocations: StepLocations | null;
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
    bufferMoves,
    onChange,
    onEditorChange,
    scopeViews = NO_SCOPE_VIEWS,
    scopeDecorations = null,
    onRegisterScopeCanvas,
    onUnregisterScopeCanvas,
    highlightedBufferId,
    stepLocations,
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
        showPlayingCode,
    } = useSettings();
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
    const { handleEditorChange, noteModelSynced } = useBufferModels({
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
    useMovedModels({ monaco, moves: bufferMoves, openFiles });
    useSlotDiffHighlights({ editor, monaco, showPlayingCode });
    useCodeDecorations({ editor, highlightedBufferId, monaco, stepLocations });
    useEditorContextKeys(editor);
    useEditorMouseGestures({
        codeStyle,
        dslReady: monaco !== null && schemas.length > 0,
        editor,
    });

    // Its own statement, so the object changes only with the appearance:
    // the Editor wrapper calls `updateOptions` for each new one.
    const options = patchEditorOptions({
        cursorStyle,
        font,
        fontLigatures,
        fontSize,
    });

    return (
        <div className="patch-editor" style={{ height: '100%' }}>
            {currentFile && (
                <Editor
                    height="100%"
                    path={formatPath(currentFile)}
                    language={bufferLanguage(currentFile)}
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
