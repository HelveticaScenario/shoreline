import { useEffect, useEffectEvent, useRef } from 'react';
import { X } from 'lucide-react';
import type { editor } from 'monaco-editor';
import type { QueuedTrigger } from '@modular/core';
import type { SongStartRefusal } from '../../shared/song/songTypes';
import { Sash } from '../components/Sash';
import { patchEditorOptions } from '../components/patchEditor/editorOptions';
import electronAPI from '../electronAPI';
import { useCustomMonaco } from '../hooks/useCustomMonaco';
import { useStoredSize } from '../hooks/useStoredSize';
import { bindEditorFocus } from '../keybindings/contextKeyBootstrap';
import { contextKeys } from '../keybindings/contextKey';
import { getActiveEditor, setActiveEditor } from '../keybindings/dispatch';
import { isInMultiplayerSession } from '../session/sessionBridge';
import { flushPendingAutoClaims } from '../session/sessionControlDrag';
import { useSettings } from '../settings/SettingsContext';
import { openCuePreview } from '../history/patchPreviewStore';
import { getErrorMessage } from '../utils/errorUtils';
import { fileName } from '../utils/fileName';
import {
    PREVIEW_SONG_CUE_COMMAND,
    RUN_SONG_COMMAND,
    RUN_SONG_FROM_CURSOR_COMMAND,
    SAVE_SONG_COMMAND,
    useSongCommands,
} from './songCommands';
import { holdSong, resumeSong, stepSong } from './songDebugControls';
import { bindSongDrop } from './songDrop';
import {
    type PreviewableCue,
    previewableCues,
    SongLineMarks,
} from './songLineMarks';
import { setSongPaneOpen } from './songPaneStore';
import { setSongRefusal, useSongRefusal } from './songRefusal';
import { SongTransport } from './SongTransport';
import { useSongFile } from './useSongFile';
import { useSongState } from './useSongState';
import './SongPane.css';

const PANE_ID = 'song-pane';
const UNSENT_EDITS =
    'Your latest edits have not reached the session yet; play again.';
const NO_CUE_TO_PREVIEW =
    "The cursor's line has no cue naming its scene or node to preview.";
const MIN_WIDTH = 240;
const maxWidth = () => Math.max(MIN_WIDTH, window.innerWidth * 0.6);
const clampWidth = (width: number) =>
    Math.min(Math.max(width, MIN_WIDTH), maxWidth());

/**
 * Makes the song editor `ed` the target of editor commands while it has the
 * focus, handing it back to `patchEditor` when it loses it, and tells the
 * keymap so the update and save keys act on the song. Returns the teardown.
 */
function bindSongEditorFocus(
    ed: editor.IStandaloneCodeEditor,
    patchEditor: () => editor.IStandaloneCodeEditor | null,
): () => void {
    const handBack = () => {
        contextKeys.set('songEditorFocus', false);
        if (getActiveEditor() === ed) {
            setActiveEditor(patchEditor());
        }
    };
    const stopFocusKeys = bindEditorFocus(ed);
    const subscriptions = [
        ed.onDidFocusEditorText(() => {
            setActiveEditor(ed);
            contextKeys.set('songEditorFocus', true);
        }),
        ed.onDidBlurEditorText(handBack),
    ];
    return () => {
        subscriptions.forEach((s) => s.dispose());
        stopFocusKeys();
        handBack();
    };
}

/** Shows what `cue` of the script in `ed` would play over the patch at `patchPath`. */
function previewCue(
    patchPath: string,
    ed: editor.IStandaloneCodeEditor,
    cue: PreviewableCue,
): void {
    openCuePreview({
        ...cue,
        filePath: patchPath,
        returnTo: ed,
        script: ed.getValue(),
    }).catch((error: unknown) => {
        console.error('Failed to preview the cue:', error);
    });
}

/**
 * The song script of the patch at `patchPath`, in an editor beside the
 * patch's, under the song's transport.
 */
export function SongPane({
    patchPath,
    songPath,
    patchEditor,
}: {
    patchPath: string;
    songPath: string;
    patchEditor: editor.IStandaloneCodeEditor | null;
}) {
    const monaco = useCustomMonaco();
    const file = useSongFile(monaco, songPath);
    const state = useSongState();
    const refusal = useSongRefusal(patchPath);
    const setRefusal = (next: SongStartRefusal | null) =>
        setSongRefusal(patchPath, next);
    const [width, setWidth] = useStoredSize(
        'modular_song_pane_width',
        clampWidth,
    );
    const hostRef = useRef<HTMLDivElement>(null);
    const editorRef = useRef<editor.IStandaloneCodeEditor | null>(null);
    const marksRef = useRef<SongLineMarks | null>(null);
    const { cursorStyle, font, fontLigatures, fontSize } = useSettings();
    const options = patchEditorOptions({
        cursorStyle,
        font,
        fontLigatures,
        fontSize,
    });

    const { model } = file;
    const ours = state.patchPath === patchPath && state.status !== 'stopped';
    const marked = ours ? state : null;
    const currentPatchEditor = useEffectEvent(() => patchEditor);
    const initialOptions = useEffectEvent(() => options);
    const currentMarked = useEffectEvent(() => marked);
    const preview = useEffectEvent(
        (ed: editor.IStandaloneCodeEditor, cue: PreviewableCue) =>
            previewCue(patchPath, ed, cue),
    );
    useEffect(() => {
        const host = hostRef.current;
        if (!monaco || !host || !model) {
            return;
        }
        const created = monaco.editor.create(host, {
            ...initialOptions(),
            model,
        });
        editorRef.current = created;
        const unbind = bindSongEditorFocus(created, currentPatchEditor);
        const unbindDrop = bindSongDrop(host, created);
        const marks = new SongLineMarks(monaco, created, (cue) =>
            preview(created, cue),
        );
        marks.show(currentMarked());
        marksRef.current = marks;
        return () => {
            marksRef.current = null;
            marks.dispose();
            unbindDrop();
            unbind();
            editorRef.current = null;
            created.dispose();
        };
    }, [monaco, model]);
    useEffect(() => {
        editorRef.current?.updateOptions(options);
    }, [options]);
    useEffect(() => {
        marksRef.current?.show(marked);
    }, [marked]);
    useEffect(() => {
        void electronAPI.song.show(patchPath, true);
        return () => void electronAPI.song.show(patchPath, false);
    }, [patchPath]);

    /**
     * Sends the script as this pane holds it: a session plays the song as
     * its shared doc holds it, so this pane's edits must reach it first.
     */
    const send = async (
        control: (text: string) => Promise<SongStartRefusal | null>,
        failure: string,
    ) => {
        if (!model) {
            return;
        }
        const sent =
            !isInMultiplayerSession() || (await flushPendingAutoClaims());
        if (!sent) {
            setRefusal({ message: UNSENT_EDITS });
            return;
        }
        try {
            setRefusal(await control(model.getValue()));
        } catch (error) {
            setRefusal({ message: getErrorMessage(error, failure) });
        }
    };
    const play = () =>
        send(
            (text) => electronAPI.song.start(patchPath, text),
            "Couldn't play the song",
        );
    const cursorLine = () => editorRef.current?.getPosition()?.lineNumber;
    const runFromCursor = () => {
        const line = cursorLine();
        if (line !== undefined) {
            void send(
                (text) => electronAPI.song.seek(patchPath, text, line),
                "Couldn't run the song from the cursor",
            );
        }
    };
    const previewAtCursor = () => {
        const ed = editorRef.current;
        const line = cursorLine();
        const cue =
            ed && previewableCues(ed.getValue()).find((c) => c.line === line);
        if (ed && cue) {
            previewCue(patchPath, ed, cue);
        } else {
            setRefusal({ message: NO_CUE_TO_PREVIEW });
        }
    };
    const stop = (trigger: QueuedTrigger) => {
        void electronAPI.song.stop(patchPath, trigger);
    };
    const reveal = (line: number) => {
        const ed = editorRef.current;
        if (ed) {
            ed.setPosition({ column: 1, lineNumber: line });
            ed.revealLineInCenter(line);
            ed.focus();
        }
    };
    useSongCommands({
        [PREVIEW_SONG_CUE_COMMAND]: previewAtCursor,
        [RUN_SONG_COMMAND]: () => void play(),
        [RUN_SONG_FROM_CURSOR_COMMAND]: runFromCursor,
        [SAVE_SONG_COMMAND]: () => void file.save(),
    });

    return (
        <section
            id={PANE_ID}
            className="song-pane"
            aria-label="Song script"
            style={width === null ? undefined : { width }}
        >
            <Sash
                panelId={PANE_ID}
                axis="x"
                grow={-1}
                min={MIN_WIDTH}
                max={maxWidth}
                label="Resize the song script"
                className="song-pane-sash"
                onSizeChange={setWidth}
            />
            <header className="song-pane-header">
                <span className="song-pane-title" title={songPath}>
                    {fileName(songPath)}
                    {file.dirty && (
                        <span className="song-pane-dirty" aria-label="Unsaved">
                            {' '}
                            ●
                        </span>
                    )}
                </span>
                <button
                    className="song-pane-close"
                    aria-label="Close the song script"
                    title="Close the song script; the song plays on"
                    onClick={() => setSongPaneOpen(patchPath, false)}
                >
                    <X size={12} />
                </button>
            </header>
            <SongTransport
                state={state}
                patchPath={patchPath}
                refusal={refusal}
                onPlay={() => void play()}
                onStop={stop}
                onHold={(trigger) => holdSong(patchPath, trigger)}
                onResume={(trigger) => resumeSong(patchPath, trigger)}
                onStep={(trigger) => void stepSong(patchPath, trigger)}
                onReveal={reveal}
            />
            {file.error && (
                <p className="song-message" data-kind="error">
                    {file.error}
                </p>
            )}
            <div ref={hostRef} className="song-editor" />
        </section>
    );
}
