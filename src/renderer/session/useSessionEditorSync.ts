import { useEffect, useEffectEvent, useRef, useSyncExternalStore } from 'react';
import type { editor } from 'monaco-editor';
import type {
    LocalTextChange,
    SessionPeer,
    SessionTextDeltaEvent,
} from '../../shared/sessionTypes';
import electronAPI from '../electronAPI';
import type { Monaco } from '../hooks/useCustomMonaco';
import { formatPath } from '../components/monaco/monacoHelpers';
import {
    fromSessionBufferPath,
    getSessionBridgeState,
    isInMultiplayerSession,
    subscribeSessionBridge,
    toSessionBufferPath,
} from './sessionBridge';

const CURSOR_THROTTLE_MS = 50;
const STYLE_ELEMENT_ID = 'shoreline-remote-cursors-style';

function safeCssId(peerId: string): string {
    return peerId.replace(/[^a-zA-Z0-9_-]/g, '_');
}

function escapeCssContent(text: string): string {
    return text.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function syncRemoteCursorStyles(peers: readonly SessionPeer[]): void {
    if (typeof document === 'undefined') {
        return;
    }
    let styleEl = document.getElementById(
        STYLE_ELEMENT_ID,
    ) as HTMLStyleElement | null;
    if (!styleEl) {
        styleEl = document.createElement('style');
        styleEl.id = STYLE_ELEMENT_ID;
        document.head.appendChild(styleEl);
    }
    const rules: string[] = [];
    for (const peer of peers) {
        const id = safeCssId(peer.id);
        const label = escapeCssContent(peer.name || 'Peer');
        rules.push(`
.remote-selection-${id} {
    background-color: color-mix(in srgb, ${peer.color} 26%, transparent);
    border-radius: 2px;
}
.remote-caret-${id} {
    border-left: 2px solid ${peer.color};
    margin-left: -1px;
    position: relative;
}
.remote-caret-${id}::after {
    content: "${label}";
    position: absolute;
    top: -16px;
    left: -1px;
    background: ${peer.color};
    color: #0b0e14;
    font-size: 10px;
    font-weight: 600;
    line-height: 14px;
    padding: 0 4px;
    border-radius: 2px;
    white-space: nowrap;
    pointer-events: none;
    z-index: 20;
}
`);
    }
    styleEl.textContent = rules.join('\n');
}

function applyEditsToModel(
    monaco: Monaco,
    model: editor.ITextModel,
    event: SessionTextDeltaEvent,
): void {
    if (event.fullContent !== undefined) {
        if (model.getValue() !== event.fullContent) {
            model.applyEdits([
                {
                    forceMoveMarkers: true,
                    range: model.getFullModelRange(),
                    text: event.fullContent,
                },
            ]);
        }
        return;
    }
    for (const op of event.ops) {
        const start = model.getPositionAt(op.startOffset);
        const end = model.getPositionAt(op.startOffset + op.deleteCount);
        model.applyEdits([
            {
                forceMoveMarkers: true,
                range: new monaco.Range(
                    start.lineNumber,
                    start.column,
                    end.lineNumber,
                    end.column,
                ),
                text: op.insertText,
            },
        ]);
    }
}

interface UseSessionEditorSyncParams {
    editor: editor.IStandaloneCodeEditor | null;
    monaco: Monaco | null;
    currentFile: string | undefined;
    /** Update React buffer content directly without triggering a local Yjs echo. */
    onRemoteBufferContent?: (absPath: string, content: string) => void;
    /** Inform `useBufferModels` that the model now holds `content`. */
    onModelSynced?: (content: string) => void;
}

/**
 * Bridges Monaco with the active multiplayer session:
 * - Ships local `onDidChangeContent` deltas to Main's Yjs doc.
 * - Applies remote Yjs deltas via `model.applyEdits` (preserving local undo stack & caret).
 * - Broadcasts local cursor/selection and renders remote peer cursors/selections.
 */
export function useSessionEditorSync({
    editor,
    monaco,
    currentFile,
    onRemoteBufferContent,
    onModelSynced,
}: UseSessionEditorSyncParams): void {
    const { snapshot } = useSyncExternalStore(
        subscribeSessionBridge,
        getSessionBridgeState,
    );
    const connected = snapshot.status === 'connected';
    const applyingRemoteRef = useRef(false);

    // 1. Capture local Monaco edits and forward them to Main's Yjs doc.
    useEffect(() => {
        if (!editor || !connected) {
            return;
        }
        let modelDisposable: { dispose: () => void } | null = null;

        const attachToModel = () => {
            modelDisposable?.dispose();
            modelDisposable = null;
            const model = editor.getModel();
            if (!model) {
                return;
            }
            modelDisposable = model.onDidChangeContent((event) => {
                if (applyingRemoteRef.current || !isInMultiplayerSession()) {
                    return;
                }
                const relPath = toSessionBufferPath(
                    model.uri?.fsPath ?? model.uri?.path ?? currentFile,
                );
                if (!relPath) {
                    return;
                }
                const changes: LocalTextChange[] = event.changes.map((c) => ({
                    deleteCount: c.rangeLength,
                    insertText: c.text,
                    startOffset: c.rangeOffset,
                }));
                if (changes.length > 0) {
                    void electronAPI.session.applyLocalEdits(relPath, changes);
                }
            });
        };

        attachToModel();
        const swapDisposable = editor.onDidChangeModel(attachToModel);
        return () => {
            modelDisposable?.dispose();
            swapDisposable.dispose();
        };
    }, [editor, connected, currentFile]);

    // 2. Apply incoming remote Yjs deltas to the matching Monaco model and buffer state.
    const applyRemoteDelta = useEffectEvent((event: SessionTextDeltaEvent) => {
        if (!monaco) {
            return;
        }
        const absPath = fromSessionBufferPath(event.filePath);
        if (!absPath) {
            return;
        }
        const model = monaco.editor.getModel(
            monaco.Uri.parse(formatPath(absPath)),
        );
        if (!model || model.isDisposed()) {
            if (event.fullContent !== undefined) {
                onRemoteBufferContent?.(absPath, event.fullContent);
            }
            return;
        }

        applyingRemoteRef.current = true;
        applyEditsToModel(monaco, model, event);
        applyingRemoteRef.current = false;

        const updated = model.getValue();
        if (editor?.getModel() === model) {
            onModelSynced?.(updated);
        }
        onRemoteBufferContent?.(absPath, updated);
    });

    useEffect(() => {
        if (!connected) {
            return;
        }
        return electronAPI.session.onTextDelta((ev) => applyRemoteDelta(ev));
    }, [connected]);

    // 3. Broadcast local cursor/selection (throttled).
    useEffect(() => {
        if (!editor || !connected) {
            return;
        }
        let timer: ReturnType<typeof setTimeout> | null = null;
        let latestPayload: Parameters<
            typeof electronAPI.session.updateCursor
        >[0] = null;

        const send = () => {
            timer = null;
            if (isInMultiplayerSession()) {
                void electronAPI.session.updateCursor(latestPayload);
            }
        };

        const emitSelection = () => {
            const model = editor.getModel();
            const sel = editor.getSelection();
            const relPath = toSessionBufferPath(
                model?.uri?.fsPath ?? model?.uri?.path ?? currentFile,
            );
            if (!sel || !relPath) {
                latestPayload = null;
            } else {
                const pos = editor.getPosition() ?? sel.getPosition();
                latestPayload = {
                    column: pos.column,
                    filePath: relPath,
                    lineNumber: pos.lineNumber,
                    selection: sel.isEmpty()
                        ? undefined
                        : {
                              endColumn: sel.endColumn,
                              endLineNumber: sel.endLineNumber,
                              startColumn: sel.startColumn,
                              startLineNumber: sel.startLineNumber,
                          },
                };
            }
            if (!timer) {
                timer = setTimeout(send, CURSOR_THROTTLE_MS);
            }
        };

        emitSelection();
        const subSel = editor.onDidChangeCursorSelection(emitSelection);
        const subModel = editor.onDidChangeModel(emitSelection);
        return () => {
            if (timer) {
                clearTimeout(timer);
            }
            subSel.dispose();
            subModel.dispose();
        };
    }, [editor, connected, currentFile]);

    // 4. Render remote peer cursors and selections in the active model.
    const decorationsRef = useRef<editor.IEditorDecorationsCollection | null>(
        null,
    );
    useEffect(() => {
        if (!editor || !monaco) {
            return;
        }
        if (!connected) {
            decorationsRef.current?.clear();
            return;
        }
        syncRemoteCursorStyles(snapshot.peers);
        const relPath = toSessionBufferPath(currentFile);
        if (!relPath) {
            decorationsRef.current?.clear();
            return;
        }
        const decorations: editor.IModelDeltaDecoration[] = [];
        for (const peer of snapshot.peers) {
            if (peer.id === snapshot.selfId || !peer.cursor) {
                continue;
            }
            if (peer.cursor.filePath !== relPath) {
                continue;
            }
            const id = safeCssId(peer.id);
            const { lineNumber, column, selection } = peer.cursor;
            decorations.push({
                options: {
                    afterContentClassName: `remote-caret-${id}`,
                    stickiness:
                        monaco.editor.TrackedRangeStickiness
                            .NeverGrowsWhenTypingAtEdges,
                },
                range: new monaco.Range(lineNumber, column, lineNumber, column),
            });
            if (selection) {
                decorations.push({
                    options: {
                        className: `remote-selection-${id}`,
                        stickiness:
                            monaco.editor.TrackedRangeStickiness
                                .NeverGrowsWhenTypingAtEdges,
                    },
                    range: new monaco.Range(
                        selection.startLineNumber,
                        selection.startColumn,
                        selection.endLineNumber,
                        selection.endColumn,
                    ),
                });
            }
        }
        if (!decorationsRef.current) {
            decorationsRef.current = editor.createDecorationsCollection([]);
        }
        decorationsRef.current.set(decorations);
    }, [
        editor,
        monaco,
        connected,
        currentFile,
        snapshot.peers,
        snapshot.selfId,
    ]);

    useEffect(
        () => () => {
            decorationsRef.current?.clear();
            decorationsRef.current = null;
        },
        [editor],
    );
}
