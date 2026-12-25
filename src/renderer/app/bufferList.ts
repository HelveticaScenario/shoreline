import type { EditorBuffer, FileBuffer } from '../types/editor';
import {
    getBufferId,
    toAbsoluteWorkspacePath,
    withSavedContent,
} from './buffers';

export const findBuffer = (
    buffers: EditorBuffer[],
    bufferId: string | undefined,
): EditorBuffer | undefined => buffers.find((b) => getBufferId(b) === bufferId);

export const findFileBuffer = (
    buffers: EditorBuffer[],
    filePath: string | undefined,
): FileBuffer | undefined =>
    buffers.find(
        (b): b is FileBuffer => b.kind === 'file' && b.filePath === filePath,
    );

/** `buffers` with `update` applied to the buffer identified by `bufferId`. */
export const updateBuffer = (
    buffers: EditorBuffer[],
    bufferId: string | undefined,
    update: (buffer: EditorBuffer) => EditorBuffer,
): EditorBuffer[] =>
    buffers.map((b) => (getBufferId(b) === bufferId ? update(b) : b));

/** `buffers` with `update` applied to the buffer open on `filePath`. */
export const updateFileBuffer = (
    buffers: EditorBuffer[],
    filePath: string,
    update: (buffer: FileBuffer) => EditorBuffer,
): EditorBuffer[] =>
    buffers.map((b) =>
        b.kind === 'file' && b.filePath === filePath ? update(b) : b,
    );

export const withoutPreview = (buffer: EditorBuffer): EditorBuffer => ({
    ...buffer,
    isPreview: false,
});

/** A clean buffer for a file just read from disk. */
export const newFileBuffer = (
    filePath: string,
    content: string,
    isPreview: boolean,
): FileBuffer => ({
    content,
    dirty: false,
    filePath,
    id: crypto.randomUUID(),
    isPreview,
    kind: 'file',
    savedContent: content,
});

/**
 * `buffers` with `buffer` opened at the end. A preview buffer takes the place
 * of the current preview unless that one has unsaved edits.
 */
export const withOpenedBuffer = (
    buffers: EditorBuffer[],
    buffer: EditorBuffer,
): EditorBuffer[] => {
    const previewIndex = buffers.findIndex((b) => b.isPreview);
    const kept =
        buffer.isPreview && previewIndex !== -1 && !buffers[previewIndex].dirty
            ? buffers.filter((_, index) => index !== previewIndex)
            : buffers;
    return [...kept, buffer];
};

/**
 * The numbers taken by `untitled-N` ids. A file saved from an untitled buffer
 * keeps its id, so buffers of every kind reserve their number.
 */
export const untitledNumbers = (buffers: readonly EditorBuffer[]): number[] =>
    buffers.flatMap(({ id }) => {
        const match = /^untitled-(\d+)$/.exec(id);
        return match ? [Number(match[1])] : [];
    });

/** The lowest free `untitled-N` id. */
export const nextUntitledId = (buffers: readonly EditorBuffer[]): string => {
    const used = new Set(untitledNumbers(buffers));
    let next = 1;
    while (used.has(next)) {
        next++;
    }
    return `untitled-${next}`;
};

/**
 * `buffers` after the untitled buffer `untitledId` was written to `filePath`
 * with `savedContent`. The buffer becomes a file buffer keeping its `id`. When
 * `filePath` is already open, the untitled buffer folds into that buffer so
 * the path keeps a single buffer identity: two buffers sharing an id would
 * make every id lookup act on whichever comes first.
 */
export const withUntitledSavedAs = (
    buffers: EditorBuffer[],
    untitledId: string,
    filePath: string,
    savedContent: string,
): EditorBuffer[] => {
    const source = findBuffer(buffers, untitledId);
    const alreadyOpen = buffers.some(
        (b) =>
            b.kind === 'file' &&
            b.filePath === filePath &&
            getBufferId(b) !== untitledId,
    );
    if (source && alreadyOpen) {
        return updateFileBuffer(
            buffers.filter((b) => getBufferId(b) !== untitledId),
            filePath,
            (b) =>
                withoutPreview(
                    withSavedContent(
                        { ...b, content: source.content },
                        savedContent,
                    ),
                ),
        );
    }
    return updateBuffer(buffers, untitledId, (b) => ({
        content: b.content,
        dirty: b.content !== savedContent,
        filePath,
        id: b.id,
        kind: 'file',
        savedContent,
    }));
};

/**
 * The path of the file a rename or delete acts on. `target` is a buffer id or
 * a path, absolute or workspace-relative; without one the active buffer's file
 * is used.
 */
export const resolveFileTarget = (
    buffers: EditorBuffer[],
    activeBufferId: string | undefined,
    workspaceRoot: string | null,
    target: string | undefined,
): string | undefined => {
    const targetPath = target
        ? toAbsoluteWorkspacePath(workspaceRoot, target)
        : undefined;
    const buffer =
        findBuffer(buffers, target) ?? findFileBuffer(buffers, targetPath);
    if (buffer?.kind === 'file') {
        return buffer.filePath;
    }
    if (targetPath) {
        return targetPath;
    }
    const active = findBuffer(buffers, activeBufferId);
    return active?.kind === 'file' ? active.filePath : undefined;
};
