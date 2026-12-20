import { useEffect, useEffectEvent, useRef, useState } from 'react';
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
import { getErrorMessage } from '../utils/errorUtils';
import { fileName } from '../utils/fileName';
import {
    RUN_SONG_COMMAND,
    SAVE_SONG_COMMAND,
    useSongCommands,
} from './songCommands';
import { bindSongDrop } from './songDrop';
import { setSongPaneOpen } from './songPaneStore';
import { SongTransport } from './SongTransport';
import { useSongFile } from './useSongFile';
import { useSongState } from './useSongState';
import './SongPane.css';

const PANE_ID = 'song-pane';
const UNSENT_EDITS =
    'Your latest edits have not reached the session yet; play again.';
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
    const [refusal, setRefusal] = useState<SongStartRefusal | null>(null);
    const [width, setWidth] = useStoredSize(
        'modular_song_pane_width',
        clampWidth,
    );
    const hostRef = useRef<HTMLDivElement>(null);
    const editorRef = useRef<editor.IStandaloneCodeEditor | null>(null);
    const { cursorStyle, font, fontLigatures, fontSize } = useSettings();
    const options = patchEditorOptions({
        cursorStyle,
        font,
        fontLigatures,
        fontSize,
    });

    const { model } = file;
    const currentPatchEditor = useEffectEvent(() => patchEditor);
    const initialOptions = useEffectEvent(() => options);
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
        return () => {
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
        void electronAPI.song.show(patchPath, true);
        return () => void electronAPI.song.show(patchPath, false);
    }, [patchPath]);

    const play = async () => {
        if (!model) {
            return;
        }
        // A session plays the song as its shared doc holds it, so this
        // pane's edits must reach it first.
        const sent =
            !isInMultiplayerSession() || (await flushPendingAutoClaims());
        if (!sent) {
            setRefusal({ message: UNSENT_EDITS });
            return;
        }
        try {
            setRefusal(
                await electronAPI.song.start(patchPath, model.getValue()),
            );
        } catch (error) {
            setRefusal({
                message: getErrorMessage(error, "Couldn't play the song"),
            });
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
        [RUN_SONG_COMMAND]: () => void play(),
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
