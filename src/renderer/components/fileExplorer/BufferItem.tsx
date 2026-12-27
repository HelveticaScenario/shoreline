import type { MouseEvent } from 'react';
import type { EditorBuffer } from '../../types/editor';
import { getBufferId } from '../../app/buffers';
import { classNames } from '../ui/classNames';
import { RenameInput } from './RenameInput';

interface BufferItemProps {
    buffer: EditorBuffer;
    isActive: boolean;
    isRunning: boolean;
    /** Whether this row shows its name as a field to rename it. */
    isRenaming: boolean;
    formatLabel: (buffer: EditorBuffer) => string;
    onSelectBuffer: (id: string) => void;
    onContextMenu: (e: MouseEvent, buffer: EditorBuffer) => void;
    onCloseBuffer: (id: string) => void;
    onRenameCommit: (path: string, newName: string) => void;
    onRenameCancel: () => void;
    onKeepBuffer: (id: string) => void;
}

/** A row of the Open Editors list. */
export function BufferItem({
    buffer,
    isActive,
    isRunning,
    isRenaming,
    formatLabel,
    onSelectBuffer,
    onContextMenu,
    onCloseBuffer,
    onRenameCommit,
    onRenameCancel,
    onKeepBuffer,
}: BufferItemProps) {
    const bufferId = getBufferId(buffer);
    const renamingFilePath =
        isRenaming && buffer.kind === 'file' ? buffer.filePath : null;
    const label = formatLabel(buffer);

    return (
        <li
            className={classNames(
                'buffer-item',
                isActive && 'active',
                buffer.dirty && 'dirty',
                isRunning && 'running',
                buffer.isPreview && 'preview',
            )}
            onClick={() =>
                renamingFilePath === null && onSelectBuffer(bufferId)
            }
            onDoubleClick={() =>
                renamingFilePath === null && onKeepBuffer(bufferId)
            }
            onContextMenu={(e) => onContextMenu(e, buffer)}
        >
            {renamingFilePath !== null ? (
                <RenameInput
                    path={renamingFilePath}
                    name={label}
                    onCommit={(newName) =>
                        onRenameCommit(renamingFilePath, newName)
                    }
                    onCancel={onRenameCancel}
                    onClick={(e) => e.stopPropagation()}
                />
            ) : (
                <span className="file-name">{label}</span>
            )}
            {renamingFilePath === null && isRunning && (
                <span className="running-badge">▶</span>
            )}
            {renamingFilePath === null && buffer.dirty && (
                <span className="dirty-dot">●</span>
            )}
            {renamingFilePath === null && (
                <button
                    className="close-button"
                    onClick={(e) => {
                        e.stopPropagation();
                        onCloseBuffer(bufferId);
                    }}
                    title="Close"
                >
                    ×
                </button>
            )}
        </li>
    );
}
