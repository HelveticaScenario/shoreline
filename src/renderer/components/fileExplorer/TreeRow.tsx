import {
    AudioLines,
    Film,
    Folder,
    FolderOpen,
    Image,
    KeyboardMusic,
    Parentheses,
    PenLine,
    type LucideIcon,
} from 'lucide-react';
import {
    useContext,
    type DragEvent,
    type FocusEvent,
    type HTMLAttributes,
    type Ref,
} from 'react';
import type {
    DragPreviewProps,
    NodeApi,
    NodeRendererProps,
    RowRendererProps,
} from 'react-arborist';
import { useDrop } from 'react-dnd';
import type { FileTreeEntry } from '../../../shared/ipcTypes';
import { toAbsoluteWorkspacePath } from '../../app/buffers';
import { lastSeparatorIndex } from '../../app/remapPath';
import { WORKSPACE_PATH_MIME } from '../monaco/workspacePathDrop';
import { classNames } from '../ui/classNames';
import { RenameInput } from './RenameInput';
import { isAsset, openNode, TreeContext } from './workspaceTreeContext';

/** The type react-arborist gives the drag of a row. */
const ROW_DRAG_TYPE = 'NODE';

const FILE_ICONS: Record<NonNullable<FileTreeEntry['fileType']>, LucideIcon> = {
    patch: Parentheses,
    wav: AudioLines,
    image: Image,
    video: Film,
    drawing: PenLine,
    syx: KeyboardMusic,
};

function EntryIcon({ node }: { node: NodeApi<FileTreeEntry> }) {
    if (node.isInternal) {
        return node.isOpen ? (
            <FolderOpen className="tree-icon" aria-hidden />
        ) : (
            <Folder className="tree-icon" aria-hidden />
        );
    }
    const FileIcon = FILE_ICONS[node.data.fileType ?? 'patch'];
    return <FileIcon className="tree-icon" aria-hidden />;
}

/**
 * The row a patch file or folder drag carries, shown only over the tree since
 * such a drag can land nowhere else. An asset drag shows the browser's own
 * drag image, which follows the pointer into the editor.
 */
export function DragPreview({ id, offset, isDragging }: DragPreviewProps) {
    const { dragInside, tree } = useContext(TreeContext)!;
    const node = id ? tree.current?.get(id) : null;
    if (!isDragging || !dragInside || !offset || !node || isAsset(node.data)) {
        return null;
    }
    return (
        <div
            className="tree-entry tree-drag-preview"
            style={{ transform: `translate(${offset.x}px, ${offset.y}px)` }}
        >
            <EntryIcon node={node} />
            <span className="tree-name">{node.data.name}</span>
        </div>
    );
}

/** Holds the rows and fills the space below them, where a drop lands in the
 *  workspace folder itself. */
export function TreeRows({
    style,
    ...props
}: HTMLAttributes<HTMLDivElement> & { ref?: Ref<HTMLDivElement> }) {
    const { aimDrop, tree } = useContext(TreeContext)!;
    const [, dropRef] = useDrop(
        () => ({
            accept: ROW_DRAG_TYPE,
            canDrop: () => tree.current?.canDrop() === true,
            drop: (_item, monitor) => {
                if (monitor.isOver({ shallow: true })) {
                    tree.current?.drop();
                }
            },
            hover: (_item, monitor) => {
                if (tree.current && monitor.isOver({ shallow: true })) {
                    aimDrop(tree.current.root.id);
                }
            },
        }),
        [aimDrop, tree],
    );
    return (
        <div
            {...props}
            ref={(el) => {
                dropRef(el);
            }}
            // The list turns pointer events off while it scrolls, and a drop
            // would then land in a folder the pointer is not over.
            style={{ ...style, minHeight: '100%', pointerEvents: 'auto' }}
            onDragOverCapture={(e) => {
                if (e.target === e.currentTarget && tree.current) {
                    aimDrop(tree.current.root.id);
                }
            }}
        />
    );
}

/** The focusable frame of a row, as wide as the tree. */
export function TreeRowFrame({
    node,
    innerRef,
    attrs,
    children,
}: RowRendererProps<FileTreeEntry>) {
    const { actions, activeFilePath, workspaceRoot } = useContext(TreeContext)!;
    const absolutePath = toAbsoluteWorkspacePath(workspaceRoot, node.data.path);

    // The tree focuses the row it holds focused again whenever that row
    // renders anew, so it lets go while the name field has the focus.
    const handleFocus = (e: FocusEvent) => {
        e.stopPropagation();
        if (e.target !== e.currentTarget) {
            node.tree.onBlur();
        } else if (!node.isFocused) {
            node.tree.focus(node.id, { scroll: false });
        }
    };

    return (
        <div
            {...attrs}
            ref={innerRef}
            style={{ ...attrs.style, minWidth: 0 }}
            aria-expanded={node.isInternal ? node.isOpen : undefined}
            aria-selected={absolutePath === activeFilePath}
            onFocus={handleFocus}
            onClick={node.handleClick}
            onContextMenu={(e) => actions.current.onContextMenu(e, node.data)}
        >
            {children}
        </div>
    );
}

export function TreeRow({
    node,
    tree,
    style,
    dragHandle,
}: NodeRendererProps<FileTreeEntry>) {
    const ctx = useContext(TreeContext)!;
    const { actions, aimDrop } = ctx;
    const entry = node.data;
    const absolutePath = toAbsoluteWorkspacePath(ctx.workspaceRoot, entry.path);
    const isRenaming = ctx.renamingPath === absolutePath;
    const asset = isAsset(entry);
    const newPath =
        ctx.renamed?.path === absolutePath ? ctx.renamed.newPath : null;
    const shownName =
        newPath?.slice(lastSeparatorIndex(newPath) + 1) ?? entry.name;

    // A drop lands in the folder under the pointer, or in the folder of the
    // file there. The frame around this element is a drop target of the
    // tree's own, which takes the drop; this one is inside it, so it has the
    // last word on where the drop goes.
    const folderId = ((node.isInternal ? node : node.parent) ?? node.tree.root)
        .id;
    const [, dropRef] = useDrop(
        () => ({
            accept: ROW_DRAG_TYPE,
            canDrop: () => false,
            hover: () => aimDrop(folderId),
        }),
        [folderId, aimDrop],
    );

    const destination = tree.dragDestinationParent;
    const inDropTarget =
        destination !== null &&
        !destination.isRoot &&
        (destination.id === node.id || destination.isAncestorOf(node));

    const className = classNames(
        'tree-entry',
        node.isInternal && 'tree-folder',
        asset && 'tree-file-asset',
        absolutePath === ctx.activeFilePath && 'active',
        node.isFocused && 'focused',
        node.isDragging && 'dragging',
        inDropTarget && 'drop-target',
    );

    // Only an asset may land in the editor, as a copy of its path. Any other
    // entry only moves, so the editor refuses it, and it keeps the tree's
    // empty drag image so no ghost of it follows the pointer there.
    const handleDragStart = (e: DragEvent<HTMLDivElement>) => {
        if (!asset) {
            e.dataTransfer.effectAllowed = 'move';
            return;
        }
        const rect = e.currentTarget.getBoundingClientRect();
        e.dataTransfer.setDragImage(
            e.currentTarget,
            e.clientX - rect.left,
            e.clientY - rect.top,
        );
        e.dataTransfer.setData(WORKSPACE_PATH_MIME, `/${entry.path}`);
        e.dataTransfer.effectAllowed = 'copyMove';
    };

    return (
        <div
            ref={(el) => {
                dragHandle?.(el);
                dropRef(el);
            }}
            style={{
                paddingLeft: `calc(var(--space-2-5) + ${style.paddingLeft}px)`,
            }}
            className={className}
            title={
                asset ? `Drag into the editor to use /${entry.path}` : undefined
            }
            onDoubleClick={
                node.isLeaf ? () => openNode(node, ctx, false) : undefined
            }
            onDragStart={handleDragStart}
            onDragOverCapture={() => aimDrop(folderId)}
        >
            <EntryIcon node={node} />
            {isRenaming ? (
                <RenameInput
                    name={entry.name}
                    path={absolutePath}
                    draftRef={ctx.draft}
                    onCommit={(newName) =>
                        actions.current.onRenameCommit(absolutePath, newName)
                    }
                    onCancel={() => actions.current.onRenameCancel()}
                    onClick={(e) => e.stopPropagation()}
                />
            ) : (
                <span className="tree-name">{shownName}</span>
            )}
        </div>
    );
}
