import { createContext, type MouseEvent, type RefObject } from 'react';
import type { NodeApi, TreeApi } from 'react-arborist';
import type { FileTreeEntry } from '../../../shared/ipcTypes';
import { toAbsoluteWorkspacePath } from '../../app/buffers';
import type { RenamedEntry } from '../../app/hooks/useFileRenameDelete';
import type { RenameDraft } from './RenameInput';

/** What the tree's rows ask the app to do. */
export interface TreeActions {
    onOpenFile: (relPath: string, options?: { preview?: boolean }) => void;
    onContextMenu: (e: MouseEvent, entry: FileTreeEntry) => void;
    /** Renames the entry at an absolute path. */
    onRenameCommit: (path: string, newName: string) => void;
    onRenameCancel: () => void;
    /** Moves a workspace-relative entry to another workspace-relative path. */
    onMove: (fromPath: string, toPath: string) => void;
}

/** What every part of the workspace tree shares. */
export interface TreeContextValue {
    workspaceRoot: string;
    /** Absolute path of the file shown in the editor. */
    activeFilePath: string | undefined;
    /** Absolute path of the entry whose row shows a name field. */
    renamingPath: string | null;
    /** An entry shown under its new name before the tree has it. */
    renamed: RenamedEntry | null;
    /** The latest actions. They change on every edit of the patch, so rows
     *  read them only when they run one. */
    actions: RefObject<TreeActions>;
    tree: RefObject<TreeApi<FileTreeEntry> | null>;
    /** What is typed in the name field, kept while its row is scrolled out. */
    draft: RefObject<RenameDraft | null>;
    /** Points the drag in progress at the folder with tree id `folderId`. */
    aimDrop: (folderId: string) => void;
    /** Whether a drag is over the tree. */
    dragInside: boolean;
}

export const TreeContext = createContext<TreeContextValue | null>(null);

export const isAsset = (entry: FileTreeEntry) =>
    entry.fileType !== undefined && entry.fileType !== 'patch';

/** Opens a patch file, or expands or collapses a folder. */
export function openNode(
    node: NodeApi<FileTreeEntry>,
    {
        actions,
        renamingPath,
        workspaceRoot,
    }: Pick<TreeContextValue, 'actions' | 'renamingPath' | 'workspaceRoot'>,
    preview: boolean,
) {
    const entry = node.data;
    if (toAbsoluteWorkspacePath(workspaceRoot, entry.path) === renamingPath) {
        return;
    }
    if (node.isInternal) {
        node.toggle();
    } else if (!isAsset(entry)) {
        actions.current.onOpenFile(entry.path, { preview });
    }
}
