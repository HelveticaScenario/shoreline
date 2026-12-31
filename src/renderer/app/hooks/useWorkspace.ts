import { useEffect, useRef, useState } from 'react';
import type { FileTreeEntry } from '../../../shared/ipcTypes';
import electronAPI from '../../electronAPI';

/** The open workspace folder and its file tree, kept current with the
 *  folder's changes on disk. */
export function useWorkspace() {
    const [root, setRoot] = useState<string | null>(null);
    /** Whether `root` says which folder is open, or that none is. */
    const [isLoaded, setIsLoaded] = useState(false);
    const [fileTree, setFileTree] = useState<FileTreeEntry[]>([]);
    const syncGenRef = useRef(0);

    /** The latest refresh, whose listing is the one shown. */
    const refreshRef = useRef(Promise.resolve());

    /** Lists the files again. Resolves once `fileTree` has a listing at least
     *  as new, which a later refresh may bring. */
    const refreshFileTree = () => {
        const refresh: Promise<void> = electronAPI.filesystem
            .listFiles()
            .then((entries) => {
                if (refreshRef.current === refresh) {
                    setFileTree(entries);
                }
            })
            .catch((error) => {
                console.error('Failed to refresh file tree:', error);
            })
            .then(() =>
                refreshRef.current === refresh ? undefined : refreshRef.current,
            );
        refreshRef.current = refresh;
        return refresh;
    };

    useEffect(() => {
        const syncWorkspace = () => {
            const gen = ++syncGenRef.current;
            electronAPI.filesystem
                .getWorkspace()
                .then((workspace) => {
                    if (syncGenRef.current !== gen) {
                        return;
                    }
                    setRoot(workspace?.path ?? null);
                    setIsLoaded(true);
                    if (workspace) {
                        void refreshFileTree();
                    } else {
                        refreshRef.current = Promise.resolve();
                        setFileTree([]);
                    }
                })
                .catch((err) => {
                    console.error('Failed to load workspace:', err);
                });
        };
        syncWorkspace();
        return electronAPI.filesystem.onTreeChange(() => {
            syncWorkspace();
        });
    }, []);

    /** Ask the user for a folder and open it; cancelling keeps the current
     *  one. Returns whether a folder was chosen. */
    const choose = async () => {
        const workspace = await electronAPI.filesystem.selectWorkspace();
        // Selecting a workspace announces a tree change, which refreshes the
        // tree.
        if (workspace) setRoot(workspace.path);
        return Boolean(workspace);
    };

    return { choose, fileTree, isLoaded, refreshFileTree, root };
}
