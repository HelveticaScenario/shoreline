import * as Y from 'yjs';

export interface DocEditedRange {
    startOffset: number;
    endOffset: number;
    startRel: Uint8Array;
    endRel: Uint8Array;
    isDelete: boolean;
}

export interface DocTextMutation {
    filePath: string;
    beforeText: string;
    afterText: string;
    /** Origin class of the transaction that mutated the document. */
    authorKind: 'local-renderer' | 'remote-peer' | 'host-control';
    /** Authoring peer ID when known (`undefined` for local renderer -> Host selfId, or disk sync). */
    authorPeerId?: string;
    /** Contiguous ranges touched in `afterText`, anchored via Yjs RelativePosition. */
    editedRanges: readonly DocEditedRange[];
    /** Resolves an earlier encoded `Y.RelativePosition` against this doc's current text. */
    resolveRelPos: (relPos: Uint8Array) => number | null;
    /** Encodes a `Y.RelativePosition` at `offset` against this doc's current text. */
    createRelPos: (offset: number, assoc?: number) => Uint8Array;
}

export interface HostControlOrigin {
    kind: 'host-control';
    peerId?: string;
}

export function isHostControlOrigin(
    origin: unknown,
): origin is HostControlOrigin {
    return (
        typeof origin === 'object' &&
        origin !== null &&
        (origin as HostControlOrigin).kind === 'host-control'
    );
}

/**
 * Who authored a transaction from its origin: the local renderer, a remote
 * peer, or a host control commit. `null` for any other origin (disk sync).
 */
export function mutationAuthor(
    origin: unknown,
    localRendererOrigin: string,
    isRemotePeerOrigin: (origin: unknown) => origin is { peerId?: string },
): Pick<DocTextMutation, 'authorKind' | 'authorPeerId'> | null {
    if (origin === localRendererOrigin) {
        return { authorKind: 'local-renderer', authorPeerId: undefined };
    }
    if (isRemotePeerOrigin(origin)) {
        return { authorKind: 'remote-peer', authorPeerId: origin.peerId };
    }
    if (isHostControlOrigin(origin)) {
        return { authorKind: 'host-control', authorPeerId: origin.peerId };
    }
    return null;
}

/** Encodes `Y.RelativePosition`s at offsets into `text`'s current content. */
export function relPosEncoder(
    text: Y.Text,
): (offset: number, assoc?: number) => Uint8Array {
    return (offset, assoc = 0) => {
        const clamped = Math.max(0, Math.min(offset, text.length));
        return Y.encodeRelativePosition(
            Y.createRelativePositionFromTypeIndex(text, clamped, assoc),
        );
    };
}

/**
 * The ranges a Yjs text delta touched in the post-edit text, each anchored
 * with relative positions. Adjacent delete+insert replacement pairs are
 * coalesced and stripped of their common prefix/suffix.
 */
export function editedRangesFromDelta(
    text: Y.Text,
    delta: Y.YTextEvent['delta'],
    beforeText: string,
    createRelPos: (offset: number, assoc?: number) => Uint8Array,
): DocEditedRange[] {
    let afterCursor = 0;
    let beforeCursor = 0;
    const editedRanges: DocEditedRange[] = [];
    const pushInsertRange = (startOffset: number, endOffset: number) => {
        if (endOffset <= startOffset) {
            return;
        }
        const clampedStart = Math.max(0, Math.min(startOffset, text.length));
        const clampedEnd = Math.max(
            clampedStart,
            Math.min(endOffset, text.length),
        );
        const startRel = createRelPos(clampedStart, 0);
        const endRel = createRelPos(
            clampedEnd,
            clampedEnd > clampedStart ? -1 : 0,
        );
        editedRanges.push({
            endOffset: clampedEnd,
            endRel,
            isDelete: false,
            startOffset: clampedStart,
            startRel,
        });
    };
    const pushDeleteRange = (atAfter: number, deleted: string) => {
        if (deleted.length === 0) {
            return;
        }
        const clamped = Math.max(0, Math.min(atAfter, text.length));
        // Anchor deletions to the preceding character (`assoc = -1`) when
        // possible so EOF deletions never become a floating EOF sentinel
        // that drifts past subsequent appends.
        const rel = createRelPos(clamped, clamped > 0 ? -1 : 0);
        editedRanges.push({
            endOffset: clamped,
            endRel: rel,
            isDelete: true,
            startOffset: clamped,
            startRel: rel,
        });
    };

    for (let i = 0; i < delta.length; i++) {
        const op = delta[i];
        if (typeof op.retain === 'number') {
            afterCursor += op.retain;
            beforeCursor += op.retain;
            continue;
        }
        // Coalesce adjacent delete+insert (or insert+delete) replacement
        // pairs and strip their exact common prefix/suffix.
        const next = delta[i + 1];
        const isDelIns =
            typeof op.delete === 'number' && typeof next?.insert === 'string';
        const isInsDel =
            typeof op.insert === 'string' && typeof next?.delete === 'number';
        if (isDelIns || isInsDel) {
            const delLen = isDelIns
                ? (op.delete as number)
                : (next.delete as number);
            const insStr = isInsDel
                ? (op.insert as string)
                : (next.insert as string);
            const deleted = beforeText.slice(
                beforeCursor,
                beforeCursor + delLen,
            );
            let prefix = 0;
            const minLen = Math.min(deleted.length, insStr.length);
            while (
                prefix < minLen &&
                deleted.charCodeAt(prefix) === insStr.charCodeAt(prefix)
            ) {
                prefix += 1;
            }
            let suffix = 0;
            while (
                suffix < minLen - prefix &&
                deleted.charCodeAt(deleted.length - 1 - suffix) ===
                    insStr.charCodeAt(insStr.length - 1 - suffix)
            ) {
                suffix += 1;
            }
            const diffStart = afterCursor + prefix;
            const diffEnd = afterCursor + insStr.length - suffix;
            const diffDeleted = deleted.slice(prefix, deleted.length - suffix);
            if (diffEnd > diffStart) {
                pushInsertRange(diffStart, diffEnd);
            } else if (diffDeleted.length > 0) {
                pushDeleteRange(diffStart, diffDeleted);
            }
            beforeCursor += delLen;
            afterCursor += insStr.length;
            i += 1;
            continue;
        }
        if (typeof op.insert === 'string') {
            const startOffset = afterCursor;
            const endOffset = afterCursor + op.insert.length;
            afterCursor = endOffset;
            pushInsertRange(startOffset, endOffset);
        } else if (typeof op.delete === 'number') {
            const deleted = beforeText.slice(
                beforeCursor,
                beforeCursor + op.delete,
            );
            beforeCursor += op.delete;
            pushDeleteRange(afterCursor, deleted);
        }
    }
    return editedRanges;
}

/**
 * Reports every text change of `entry`'s doc after seeding to the current
 * listener as a `DocTextMutation`, skipping `initOrigin` transactions, no-op
 * changes and origins `classify` does not attribute. `entry.lastText` tracks
 * the text between changes.
 */
export function observeTextMutations(
    text: Y.Text,
    entry: { path: string; lastText: string },
    options: {
        initOrigin: string;
        classify: (
            origin: unknown,
        ) => Pick<DocTextMutation, 'authorKind' | 'authorPeerId'> | null;
        getListener: () => ((mutation: DocTextMutation) => void) | undefined;
        resolveRelPos: (
            filePath: string,
            relBytes: Uint8Array,
        ) => number | null;
    },
): void {
    text.observe((yEvent, tx) => {
        const beforeText = entry.lastText;
        const afterText = text.toJSON();
        entry.lastText = afterText;
        if (tx.origin === options.initOrigin || beforeText === afterText) {
            return;
        }
        const listener = options.getListener();
        if (!listener) {
            return;
        }
        const author = options.classify(tx.origin);
        if (!author) {
            return;
        }
        const createRelPos = relPosEncoder(text);
        const editedRanges = editedRangesFromDelta(
            text,
            yEvent.delta,
            beforeText,
            createRelPos,
        );
        listener({
            ...author,
            afterText,
            beforeText,
            createRelPos,
            editedRanges,
            filePath: entry.path,
            resolveRelPos: (relBytes: Uint8Array) =>
                options.resolveRelPos(entry.path, relBytes),
        });
    });
}
