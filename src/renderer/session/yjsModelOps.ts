import * as Y from 'yjs';
import { normalizeLf } from '../../shared/sessionPaths';

/** Minimal subset of Monaco `ITextModel` needed by `YjsModelBinding` (easy to mock in unit tests). */
export interface BindableTextModel {
    isDisposed(): boolean;
    getEOL(): string;
    setEOL(eol: number): void;
    getValue(): string;
    getVersionId(): number;
    getFullModelRange(): {
        startLineNumber: number;
        startColumn: number;
        endLineNumber: number;
        endColumn: number;
    };
    getPositionAt(offset: number): { lineNumber: number; column: number };
    applyEdits(
        operations: Array<{
            range: {
                startLineNumber: number;
                startColumn: number;
                endLineNumber: number;
                endColumn: number;
            };
            text: string | null;
            forceMoveMarkers?: boolean;
        }>,
    ): unknown;
    getDecorationRange(id: string): {
        startLineNumber: number;
        startColumn: number;
    } | null;
    deltaDecorations(
        oldIds: string[],
        added: Array<{
            range: ReturnType<BindableTextModel['getFullModelRange']>;
            options: {
                after: { content: string; cursorStops: number };
                description: string;
                stickiness: number;
            };
        }>,
    ): string[];
}

/** The model range between two offsets. */
export function rangeBetween(
    model: BindableTextModel,
    startOffset: number,
    endOffset: number,
) {
    const start = model.getPositionAt(startOffset);
    const end = model.getPositionAt(endOffset);
    return {
        endColumn: end.column,
        endLineNumber: end.lineNumber,
        startColumn: start.column,
        startLineNumber: start.lineNumber,
    };
}

export interface LocalContentChange {
    rangeOffset: number;
    rangeLength: number;
    text: string;
}

interface RawEditOp {
    startOffset: number;
    endOffset: number;
    text: string;
}

/** A `Y.Text` delta as edits in the changed doc's old offsets. */
export function yDeltaToEditOps(delta: Y.YTextEvent['delta']): RawEditOp[] {
    const ops: RawEditOp[] = [];
    let preOffset = 0;
    for (const item of delta) {
        if (typeof item.retain === 'number') {
            preOffset += item.retain;
        } else if (typeof item.delete === 'number') {
            const startOffset = preOffset;
            preOffset += item.delete;
            ops.push({ endOffset: preOffset, startOffset, text: '' });
        } else if (typeof item.insert === 'string') {
            const prev = ops.at(-1);
            if (prev && prev.endOffset === preOffset) {
                prev.text += item.insert;
            } else {
                ops.push({
                    endOffset: preOffset,
                    startOffset: preOffset,
                    text: item.insert,
                });
            }
        }
    }
    return ops;
}

export function applyLocalChangesToYText(
    doc: Y.Doc,
    yText: Y.Text,
    changes: readonly LocalContentChange[],
    origin: string,
): void {
    doc.transact(() => {
        const sorted = [...changes].sort(
            (a, b) => b.rangeOffset - a.rangeOffset,
        );
        for (const change of sorted) {
            if (change.rangeOffset >= 0 && change.rangeOffset <= yText.length) {
                const maxDel = Math.min(
                    change.rangeLength,
                    yText.length - change.rangeOffset,
                );
                if (maxDel > 0) {
                    yText.delete(change.rangeOffset, maxDel);
                }
                const text = normalizeLf(change.text);
                if (text.length > 0) {
                    yText.insert(change.rangeOffset, text);
                }
            }
        }
    }, origin);
}

export function encodeRelPosFromText(yText: Y.Text, offset: number): number[] {
    const clamped = Math.max(0, Math.min(offset, yText.length));
    const rel = Y.createRelativePositionFromTypeIndex(yText, clamped);
    return Array.from(Y.encodeRelativePosition(rel));
}

export function resolveRelPosInDoc(
    doc: Y.Doc,
    yText: Y.Text,
    bytes: readonly number[] | undefined,
): number | null {
    if (!bytes?.length) {
        return null;
    }
    try {
        const rel = Y.decodeRelativePosition(new Uint8Array(bytes));
        const abs = Y.createAbsolutePositionFromRelativePosition(rel, doc);
        if (!abs || abs.type !== yText) {
            return null;
        }
        return abs.index;
    } catch {
        return null;
    }
}

export function setModelLfQuietly(
    model: BindableTextModel,
    eolLf: number,
    withApplyingRemote: (fn: () => void) => void,
): void {
    if (model.getEOL() === '\n') {
        return;
    }
    withApplyingRemote(() => {
        model.setEOL(eolLf);
    });
}

export function replaceModelText(
    model: BindableTextModel,
    nextText: string,
    withApplyingRemote: (fn: () => void) => void,
): void {
    if (normalizeLf(model.getValue()) === nextText) {
        return;
    }
    withApplyingRemote(() => {
        model.applyEdits([
            {
                forceMoveMarkers: false,
                range: model.getFullModelRange(),
                text: nextText,
            },
        ]);
    });
}

export function applyYDeltaToModel(
    model: BindableTextModel,
    delta: Y.YTextEvent['delta'],
    expectedText: string,
    eolLf: number,
    withApplyingRemote: (fn: () => void) => void,
): void {
    setModelLfQuietly(model, eolLf, withApplyingRemote);
    if (normalizeLf(model.getValue()) === expectedText) {
        return;
    }
    const ops = yDeltaToEditOps(delta);
    withApplyingRemote(() => {
        if (ops.length > 0) {
            model.applyEdits(
                ops.map((op) => ({
                    forceMoveMarkers: false,
                    range: rangeBetween(model, op.startOffset, op.endOffset),
                    text: op.text,
                })),
            );
        }
        if (normalizeLf(model.getValue()) !== expectedText) {
            model.applyEdits([
                {
                    forceMoveMarkers: false,
                    range: model.getFullModelRange(),
                    text: expectedText,
                },
            ]);
        }
    });
}

/** Moves the docs at or under `oldRel` to `newRel`, and returns them. */
export function renameDocEntries<T extends { path: string; disposed: boolean }>(
    docs: Map<string, T>,
    oldRel: string,
    newRel: string,
    disposeEntry: (entry: T) => void,
): T[] {
    if (oldRel === newRel) {
        return [];
    }
    const moved: T[] = [];
    const moveKey = (fromKey: string, toKey: string, entry: T) => {
        const existingDest = docs.get(toKey);
        if (existingDest && existingDest !== entry) {
            disposeEntry(existingDest);
        }
        docs.delete(fromKey);
        entry.path = toKey;
        docs.set(toKey, entry);
        moved.push(entry);
    };
    const direct = docs.get(oldRel);
    if (direct && !direct.disposed) {
        moveKey(oldRel, newRel, direct);
    }
    const prefix = `${oldRel}/`;
    for (const [key, entry] of [...docs]) {
        if (key.startsWith(prefix)) {
            moveKey(key, `${newRel}${key.slice(oldRel.length)}`, entry);
        }
    }
    return moved;
}
