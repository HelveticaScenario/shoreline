import {
    useEffect,
    useEffectEvent,
    useLayoutEffect,
    useRef,
    useState,
    type RefObject,
} from 'react';
import type { TreeApi } from 'react-arborist';
import type { FileTreeEntry } from '../../../shared/ipcTypes';
import { remapPath } from '../../app/remapPath';
import {
    entryPaths,
    readExpandedFolders,
    storeExpandedFolders,
} from './expandedFolders';

/** Runs `change` with `flag` set. */
function withFlag(flag: RefObject<boolean>, change: () => void) {
    flag.current = true;
    try {
        change();
    } finally {
        flag.current = false;
    }
}

/**
 * Which folders of the tree are expanded, remembered between launches. Showing
 * a file in the editor expands the folders around it, which is not remembered.
 * A renamed or moved folder stays as it was, along with those inside it.
 */
export function useFolderState({
    activePath,
    fileTree,
    isShown,
    tree: treeRef,
}: {
    /** Workspace-relative path of the file shown in the editor. */
    activePath: string | undefined;
    fileTree: FileTreeEntry[];
    /** Whether the tree is on screen, which it is once it has a size. */
    isShown: boolean;
    tree: RefObject<TreeApi<FileTreeEntry> | null>;
}) {
    const [initialOpenState] = useState(readExpandedFolders);
    /** The folders expanded only to show the active file. */
    const revealed = useRef(new Set<string>());
    /** Set while the tree expands folders the user did not. */
    const isRevealing = useRef(false);
    /** The moves asked for that the listing does not show yet. */
    const moves = useRef<{ from: string; to: string }[]>([]);
    const fileTreeRef = useRef(fileTree);
    useLayoutEffect(() => {
        fileTreeRef.current = fileTree;
    }, [fileTree]);

    const onToggle = (id: string) => {
        if (isRevealing.current) {
            revealed.current.add(id);
            return;
        }
        revealed.current.delete(id);
        if (treeRef.current) {
            storeExpandedFolders(
                treeRef.current.openState,
                revealed.current,
                fileTreeRef.current,
            );
        }
    };

    /** Expands under `to` what was expanded under `from`, and keeps the
     *  keyboard focus on an entry that moved. */
    const carryMove = (from: string, to: string) => {
        const tree = treeRef.current;
        if (!tree) return;
        for (const [id, isOpen] of Object.entries(tree.openState)) {
            const moved = remapPath(id, from, to);
            if (moved === id || !isOpen) continue;
            if (revealed.current.has(id)) {
                withFlag(isRevealing, () => tree.open(moved));
            } else {
                tree.open(moved);
            }
            tree.close(id);
        }
        const focused = tree.state.nodes.focus.id;
        const movedFocus = focused && remapPath(focused, from, to);
        if (tree.hasFocus && movedFocus && movedFocus !== focused) {
            tree.focus(movedFocus, { scroll: false });
        }
    };
    const settleMoves = useEffectEvent(() => {
        if (moves.current.length === 0) return;
        const present = entryPaths(fileTree);
        const landed = moves.current.filter(
            ({ from, to }) => present.has(to) && !present.has(from),
        );
        moves.current = moves.current.filter((move) => !landed.includes(move));
        for (const { from, to } of landed) {
            carryMove(from, to);
        }
    });
    useLayoutEffect(() => settleMoves(), [fileTree]);

    const shownPath =
        activePath !== undefined && entryPaths(fileTree).has(activePath)
            ? activePath
            : undefined;
    const reveal = useEffectEvent((path: string | undefined) => {
        const tree = treeRef.current;
        if (path === undefined) {
            tree?.deselectAll();
        } else {
            withFlag(isRevealing, () => tree?.select(path, { focus: false }));
        }
    });
    useEffect(() => {
        if (isShown) reveal(shownPath);
    }, [isShown, shownPath]);

    return {
        initialOpenState,
        /** Call as an entry is renamed or moved, before the listing shows it. */
        noteMove: (from: string, to: string) => {
            moves.current = [
                ...moves.current.filter((move) => move.from !== from),
                { from, to },
            ];
        },
        onToggle,
    };
}
