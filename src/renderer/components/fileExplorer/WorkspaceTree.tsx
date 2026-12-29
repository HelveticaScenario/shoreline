import {
    useEffect,
    useLayoutEffect,
    useRef,
    useState,
    type DragEvent,
} from 'react';
import { Tree, type NodeApi, type TreeApi } from 'react-arborist';
import type { FileTreeEntry } from '../../../shared/ipcTypes';
import type { RenamedEntry } from '../../app/hooks/useFileRenameDelete';
import { renamedFilePath, toAbsoluteWorkspacePath } from '../../app/buffers';
import { classNames } from '../ui/classNames';
import type { RenameDraft } from './RenameInput';
import { useTreeKeys } from './treeKeys';
import { useElementSize, useRowMetrics } from './treeMeasure';
import { DragPreview, TreeRow, TreeRowFrame, TreeRows } from './TreeRow';
import { useFolderState } from './useFolderState';
import {
    openNode,
    TreeContext,
    type TreeActions,
    type TreeContextValue,
} from './workspaceTreeContext';

interface WorkspaceTreeProps extends TreeActions {
    workspaceRoot: string;
    fileTree: FileTreeEntry[];
    /** Absolute path of the file shown in the editor. */
    activeFilePath?: string;
    /** Absolute path of the entry whose row shows a name field. */
    renamingPath: string | null;
    /** An entry shown under its new name before `fileTree` has it. */
    renamed: RenamedEntry | null;
    /** Whether dragging an entry onto a folder moves it. */
    canMove: boolean;
}

const childrenOf = (entry: FileTreeEntry) =>
    entry.type === 'directory' ? (entry.children ?? []) : null;

/** Refuses a drop that would leave an entry where it is, or put a folder
 *  inside itself. */
const refusesDrop = ({
    parentNode,
    dragNodes,
}: {
    parentNode: NodeApi<FileTreeEntry>;
    dragNodes: NodeApi<FileTreeEntry>[];
}) =>
    dragNodes.every((node) => node.parent?.id === parentNode.id) ||
    dragNodes.some(
        (node) => node.id === parentNode.id || node.isAncestorOf(parentNode),
    );

// A move always lands in a folder, whose rows highlight to show it.
const NoCursor = () => null;

/**
 * The workspace's files and folders. A click opens a patch as a preview, a
 * double click or Enter keeps it open, and dragging an entry onto a folder
 * moves it there. Asset files dragged into the editor insert their path.
 */
export function WorkspaceTree({
    workspaceRoot,
    fileTree,
    activeFilePath,
    renamingPath,
    renamed,
    canMove,
    onOpenFile,
    onContextMenu,
    onRenameCommit,
    onRenameCancel,
    onMove,
}: WorkspaceTreeProps) {
    const tree = useRef<TreeApi<FileTreeEntry> | null>(null);
    const draft = useRef<RenameDraft | null>(null);
    const [probeRef, { indent, rowHeight }] = useRowMetrics();
    const [setContainer, container, { width, height }] = useElementSize();
    const [dragInside, setDragInside] = useState(false);
    const [dropsAtRoot, setDropsAtRoot] = useState(false);
    const isShown = container !== null && rowHeight > 0;

    const { initialOpenState, noteMove, onToggle } = useFolderState({
        activePath:
            activeFilePath?.startsWith(`${workspaceRoot}/`) === true
                ? activeFilePath.slice(workspaceRoot.length + 1)
                : undefined,
        fileTree,
        isShown,
        tree,
    });

    // Every prop and context value the tree gets stays the same from edit to
    // edit of the patch: a new one makes it rebuild every row.
    const actions = useRef({
        onContextMenu,
        onMove,
        onOpenFile,
        onRenameCancel,
        onRenameCommit,
    });
    useLayoutEffect(() => {
        actions.current = {
            onContextMenu,
            onMove: (fromPath, toPath) => {
                noteMove(fromPath, toPath);
                onMove(fromPath, toPath);
            },
            onOpenFile,
            onRenameCancel,
            onRenameCommit: (path, newName) => {
                const newPath = renamedFilePath(path, newName);
                if (newPath) {
                    const start = workspaceRoot.length + 1;
                    noteMove(path.slice(start), newPath.slice(start));
                }
                onRenameCommit(path, newName);
            },
        };
    });

    // What was typed is dropped with the rename it was typed for.
    useLayoutEffect(() => {
        if (draft.current?.path !== renamingPath) {
            draft.current = null;
        }
    }, [renamingPath]);

    // A focused row that is scrolled out leaves the page without a blur, so
    // the tree would take the focus back as the row returns.
    useEffect(() => {
        if (!container) return;
        const onFocusIn = (e: globalThis.FocusEvent) => {
            if (
                !container.contains(e.target as Node) &&
                tree.current?.hasFocus
            ) {
                tree.current.onBlur();
            }
        };
        document.addEventListener('focusin', onFocusIn);
        return () => document.removeEventListener('focusin', onFocusIn);
    }, [container]);

    // react-dnd's hover comes a frame late and from the row the pointer was on
    // when that frame began. Rows aim on every dragover as well, before
    // react-dnd rules on it, so a release right after crossing onto a row
    // lands there.
    const aimDrop = (folderId: string) => {
        const api = tree.current;
        if (api?.dragNodes.length) {
            api.hover({ index: null, parentId: folderId }, null);
            setDropsAtRoot(folderId === api.root.id && api.canDrop());
        }
    };
    const endDrag = () => {
        setDragInside(false);
        setDropsAtRoot(false);
    };
    const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
            tree.current?.hover(null, null);
            endDrag();
        }
    };

    const context: TreeContextValue = {
        actions,
        activeFilePath,
        aimDrop,
        draft,
        dragInside,
        renamed,
        renamingPath,
        tree,
        workspaceRoot,
    };
    const handleKeyDown = useTreeKeys({
        actions,
        renamingPath,
        tree,
        workspaceRoot,
    });

    return (
        <div
            className={classNames(
                'workspace-tree',
                dropsAtRoot && 'drop-target',
            )}
            ref={setContainer}
            onKeyDownCapture={handleKeyDown}
            onDragEnter={() => setDragInside(true)}
            onDragOver={(e) => {
                // An entry dragged within the tree only moves, so a drag
                // held with Option or Alt, which asks to copy, moves too.
                if (
                    e.dataTransfer.dropEffect === 'copy' &&
                    tree.current?.dragNodes.length
                ) {
                    e.dataTransfer.dropEffect = 'move';
                }
            }}
            onDragLeave={handleDragLeave}
            onDragEnd={endDrag}
            onDrop={endDrag}
        >
            <div className="workspace-tree-probe" ref={probeRef} aria-hidden />
            {isShown && (
                <TreeContext.Provider value={context}>
                    <Tree<FileTreeEntry>
                        ref={tree}
                        data={fileTree}
                        idAccessor="path"
                        childrenAccessor={childrenOf}
                        openByDefault={false}
                        initialOpenState={initialOpenState}
                        disableMultiSelection
                        disableEdit
                        disableDrag={(entry) =>
                            toAbsoluteWorkspacePath(
                                workspaceRoot,
                                entry.path,
                            ) === renamingPath
                        }
                        disableDrop={canMove ? refusesDrop : true}
                        onActivate={(node) =>
                            openNode(
                                node,
                                { actions, renamingPath, workspaceRoot },
                                true,
                            )
                        }
                        onToggle={onToggle}
                        onMove={({ dragNodes, parentNode }) => {
                            const dir =
                                parentNode && !parentNode.isRoot
                                    ? `${parentNode.data.path}/`
                                    : '';
                            for (const node of dragNodes) {
                                actions.current.onMove(
                                    node.data.path,
                                    `${dir}${node.data.name}`,
                                );
                            }
                        }}
                        dndRootElement={container}
                        renderCursor={NoCursor}
                        renderDragPreview={DragPreview}
                        renderRow={TreeRowFrame}
                        innerElementType={TreeRows}
                        width={width}
                        height={height}
                        rowHeight={rowHeight}
                        // A screenful of rows past each edge, so a fast
                        // scroll never shows blank space before they render.
                        overscanCount={Math.ceil(height / rowHeight)}
                        indent={indent}
                        className="workspace-tree-list"
                        rowClassName="workspace-tree-row"
                        aria-label="Workspace files"
                    >
                        {TreeRow}
                    </Tree>
                </TreeContext.Provider>
            )}
        </div>
    );
}
