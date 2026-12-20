import { useEffect, useEffectEvent, useMemo, useRef } from 'react';
import type { editor } from 'monaco-editor';
import type { FileTreeEntry } from '../../shared/ipcTypes';
import { isSongPath, patchPathsFor } from '../../shared/song/songPaths';
import { toAbsoluteWorkspacePath } from '../app/buffers';
import { modelMatchesBuffer } from '../app/hooks/runEditorModel';
import electronAPI from '../electronAPI';
import { historyTargetOf } from '../history/historyTarget';
import type { EditorBuffer } from '../types/editor';
import { SongButton } from './SongButton';
import {
    OPEN_SONG_COMMAND,
    STOP_SONG_COMMAND,
    songTargetOf,
    useSongCommands,
} from './songCommands';
import { useSongDebugCommands } from './songDebugControls';
import { SongPane } from './SongPane';
import { setSongPaneOpen, useSongPaneOpen } from './songPaneStore';
import { withSongOwnedControls } from './songControls';
import { ownedSlotSpans, SongSlotZones, songZonesFor } from './SongSlotZones';
import { useSongState } from './useSongState';
import './song.css';

/** How long after an edit the zones follow the slots they sit above. */
const ZONE_DELAY_MS = 150;

/** Every file path of `tree`, relative to the workspace folder. */
function filePaths(tree: readonly FileTreeEntry[]): Set<string> {
    const paths = new Set<string>();
    const visit = (entries: readonly FileTreeEntry[]) => {
        for (const entry of entries) {
            if (entry.type === 'file') {
                paths.add(entry.path);
            }
            visit(entry.children ?? []);
        }
    };
    visit(tree);
    return paths;
}

/** The patch song script `songRelPath` pairs with in `tree`, or null for none. */
export function patchOfSong(
    songRelPath: string,
    tree: readonly FileTreeEntry[],
): string | null {
    const paths = filePaths(tree);
    return patchPathsFor(songRelPath).find((p) => paths.has(p)) ?? null;
}

/**
 * Shows the song's slots in the patch editor `ed` while it shows the patch
 * the song plays: a zone above each, which re-attaches a detached one.
 */
function useSongSlotZones(ed: editor.IStandaloneCodeEditor | null): void {
    const state = useSongState();
    const zonesRef = useRef<SongSlotZones | null>(null);
    const reattach = useEffectEvent((slot: string) => {
        if (state.patchPath !== null) {
            void electronAPI.song.reattach(state.patchPath, slot);
        }
    });
    const place = useEffectEvent(() => {
        const model = ed?.getModel() ?? null;
        const { patchPath } = state;
        const shows =
            model !== null &&
            patchPath !== null &&
            state.status !== 'stopped' &&
            modelMatchesBuffer(model, patchPath);
        zonesRef.current?.show(
            shows ? songZonesFor(model.getValue(), state, patchPath) : [],
        );
    });
    useEffect(() => {
        if (!ed) {
            return;
        }
        const zones = new SongSlotZones(ed, (slot) => reattach(slot));
        zonesRef.current = zones;
        place();
        let timer: ReturnType<typeof setTimeout> | undefined;
        const subscriptions = [
            ed.onDidChangeModel(() => place()),
            ed.onDidChangeModelContent(() => {
                clearTimeout(timer);
                timer = setTimeout(() => place(), ZONE_DELAY_MS);
            }),
        ];
        return () => {
            clearTimeout(timer);
            subscriptions.forEach((s) => s.dispose());
            zonesRef.current = null;
            zones.dispose();
        };
    }, [ed]);
    useEffect(() => {
        place();
    }, [state]);
}

/**
 * The song of the active patch, as the app shows it: its pane beside the
 * patch editor, the Song button over that editor, the zones of its slots,
 * and the song's commands, Hold and Step among them. A song script opened
 * from the file tree opens its patch with the pane.
 */
export function useSong({
    activeBufferId,
    buffers,
    workspaceRoot,
    fileTree,
    openFile,
    patchEditor,
    patchCode,
}: {
    activeBufferId: string | undefined;
    buffers: readonly EditorBuffer[];
    workspaceRoot: string | null;
    fileTree: readonly FileTreeEntry[];
    openFile: (
        relPath: string,
        options?: { preview?: boolean },
    ) => Promise<void>;
    patchEditor: editor.IStandaloneCodeEditor | null;
    /** The active buffer's text. */
    patchCode: string;
}) {
    const target = songTargetOf(
        historyTargetOf(buffers, activeBufferId, workspaceRoot),
    );
    const open = useSongPaneOpen(target.patchPath);
    const state = useSongState();
    useSongSlotZones(patchEditor);
    useSongDebugCommands(state);
    useSongCommands({
        [OPEN_SONG_COMMAND]: () => {
            if (target.patchPath !== null) {
                setSongPaneOpen(target.patchPath, true);
            }
        },
        [STOP_SONG_COMMAND]: () => {
            if (state.patchPath !== null) {
                void electronAPI.song.stop(state.patchPath, 'NextBar');
            }
        },
    });

    const openFromTree = async (
        relPath: string,
        options?: { preview?: boolean },
    ) => {
        const patch = isSongPath(relPath)
            ? patchOfSong(relPath, fileTree)
            : null;
        if (patch === null || workspaceRoot === null) {
            await openFile(relPath, options);
            return;
        }
        await openFile(patch, options);
        setSongPaneOpen(toAbsoluteWorkspacePath(workspaceRoot, patch), true);
    };

    const shown = open && target.patchPath !== null ? target : null;
    const songSpans = useMemo(
        () =>
            ownedSlotSpans(patchCode, state, target.patchPath).filter(
                ({ slot }) => !state.detached.includes(slot),
            ),
        [patchCode, state, target.patchPath],
    );
    return {
        /** `views` of the active buffer with the controls the song plays dimmed. */
        ownControls: <V extends Parameters<typeof withSongOwnedControls>[0]>(
            views: V,
        ) => withSongOwnedControls(views, songSpans),
        /** The song script the pane shows, which the editor binds as an open file. */
        openPaths: shown ? [shown.songPath] : [],
        openFile: openFromTree,
        button: (
            <SongButton
                target={target}
                className="song-button song-editor-button"
            />
        ),
        pane: shown && (
            <SongPane
                patchPath={shown.patchPath}
                songPath={shown.songPath}
                patchEditor={patchEditor}
            />
        ),
    };
}
