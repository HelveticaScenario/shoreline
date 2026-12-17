import { useEffect, useEffectEvent, useRef, useSyncExternalStore } from 'react';
import type { editor } from 'monaco-editor';
import * as Y from 'yjs';
import type {
    SessionPeer,
    SessionYjsUpdateEvent,
} from '../../shared/sessionTypes';
import electronAPI from '../electronAPI';
import type { Monaco } from '../hooks/useCustomMonaco';
import { formatPath } from '../components/monaco/monacoHelpers';
import {
    fromSessionBufferPath,
    getSessionBridgeState,
    isInMultiplayerSession,
    modelUriToSessionBufferPath,
    subscribeSessionBridge,
    toSessionBufferPath,
} from './sessionBridge';

const CURSOR_THROTTLE_MS = 50;
const STYLE_ELEMENT_ID = 'shoreline-remote-cursors-style';
const LOCAL_ORIGIN = 'monaco-local';
const REMOTE_ORIGIN = 'session-remote';
const HYDRATE_ORIGIN = 'session-hydrate';
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const FALLBACK_PEER_COLOR = '#7dd3fc';

interface PendingLocalChange {
    rangeOffset: number;
    rangeLength: number;
    text: string;
}

interface RendererDocEntry {
    doc: Y.Doc;
    text: Y.Text;
    hydrated: boolean;
    pendingRemote: Uint8Array[];
    pendingLocal: PendingLocalChange[][];
    disposed: boolean;
}

function normalizeLf(value: string): string {
    return value.includes('\r') ? value.replace(/\r\n?/g, '\n') : value;
}

function safeCssId(peerId: string): string {
    return peerId.replace(/[^a-zA-Z0-9_-]/g, '_');
}

function sanitizeColor(color: string): string {
    return HEX_COLOR_RE.test(color) ? color : FALLBACK_PEER_COLOR;
}

function escapeCssContent(text: string): string {
    let out = '';
    for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        const ch = text[i];
        if (code < 0x20 || code === 0x7f) {
            out += ' ';
        } else if (ch === '\\') {
            out += '\\\\';
        } else if (ch === '"') {
            out += '\\"';
        } else {
            out += ch;
        }
    }
    return out;
}

function disposeDocEntry(entry: RendererDocEntry): void {
    entry.disposed = true;
    entry.doc.destroy();
}

function disposeAllDocs(docs: Map<string, RendererDocEntry>): void {
    for (const entry of docs.values()) {
        disposeDocEntry(entry);
    }
    docs.clear();
}

function pruneClosedDocs(
    docs: Map<string, RendererDocEntry>,
    openRelPaths: ReadonlySet<string>,
): void {
    for (const [rel, entry] of docs) {
        if (!openRelPaths.has(rel)) {
            disposeDocEntry(entry);
            docs.delete(rel);
        }
    }
}

function peerStyleKey(peers: readonly SessionPeer[]): string {
    return peers.map((p) => `${p.id}\0${p.name}\0${p.color}`).join('\n');
}

function syncRemoteCursorStyles(
    peers: readonly SessionPeer[],
    lastKeyRef: { current: string },
): void {
    if (typeof document === 'undefined') {
        return;
    }
    const nextKey = peerStyleKey(peers);
    if (nextKey === lastKeyRef.current) {
        return;
    }
    lastKeyRef.current = nextKey;

    let styleEl = document.getElementById(
        STYLE_ELEMENT_ID,
    ) as HTMLStyleElement | null;
    if (peers.length === 0) {
        if (styleEl) {
            styleEl.textContent = '';
        }
        return;
    }
    if (!styleEl) {
        styleEl = document.createElement('style');
        styleEl.id = STYLE_ELEMENT_ID;
        document.head.appendChild(styleEl);
    }
    const rules: string[] = [];
    for (const peer of peers) {
        const id = safeCssId(peer.id);
        const color = sanitizeColor(peer.color);
        const label = escapeCssContent(peer.name || 'Peer');
        rules.push(`
.remote-selection-${id} {
    background-color: color-mix(in srgb, ${color} 26%, transparent);
    border-radius: 2px;
}
.remote-caret-${id} {
    border-left: 2px solid ${color};
    margin-left: -1px;
    position: relative;
}
.remote-caret-${id}::after {
    content: "${label}";
    position: absolute;
    bottom: 100%;
    left: -1px;
    margin-bottom: 1px;
    background: ${color};
    color: #0b0e14;
    font-size: 10px;
    font-weight: 600;
    line-height: 14px;
    padding: 0 4px;
    border-radius: 3px 3px 3px 0;
    white-space: nowrap;
    pointer-events: none;
    z-index: 20;
}
`);
    }
    rules.push(`
.remote-caret-below::after {
    bottom: auto;
    top: 100%;
    margin-bottom: 0;
    margin-top: 1px;
    border-radius: 0 3px 3px 3px;
}
`);
    styleEl.textContent = rules.join('\n');
}

function setModelLfQuietly(
    monaco: Monaco,
    model: editor.ITextModel,
    applyingRef: { current: boolean },
): void {
    if (model.getEOL() === '\n') {
        return;
    }
    applyingRef.current = true;
    try {
        model.setEOL(monaco.editor.EndOfLineSequence.LF);
    } finally {
        applyingRef.current = false;
    }
}

function replaceModelText(
    model: editor.ITextModel,
    nextText: string,
    applyingRef: { current: boolean },
): void {
    if (normalizeLf(model.getValue()) === nextText) {
        return;
    }
    applyingRef.current = true;
    try {
        model.applyEdits([
            {
                forceMoveMarkers: false,
                range: model.getFullModelRange(),
                text: nextText,
            },
        ]);
    } finally {
        applyingRef.current = false;
    }
}

interface RawEditOp {
    startOffset: number;
    endOffset: number;
    text: string;
}

function yDeltaToEditOps(delta: Y.YTextEvent['delta']): RawEditOp[] {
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
            if (prev && prev.text === '' && prev.endOffset === preOffset) {
                // Merge adjacent delete + insert at the same boundary into one
                // replacement so Monaco keeps markers and selections cleaner.
                prev.text = item.insert;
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

function applyYDeltaToModel(
    monaco: Monaco,
    model: editor.ITextModel,
    delta: Y.YTextEvent['delta'],
    expectedText: string,
    applyingRef: { current: boolean },
): void {
    const ops = yDeltaToEditOps(delta);
    applyingRef.current = true;
    try {
        if (ops.length > 0) {
            const edits: editor.IIdentifiedSingleEditOperation[] = ops.map(
                (op) => {
                    const start = model.getPositionAt(op.startOffset);
                    const end = model.getPositionAt(op.endOffset);
                    return {
                        forceMoveMarkers: false,
                        range: new monaco.Range(
                            start.lineNumber,
                            start.column,
                            end.lineNumber,
                            end.column,
                        ),
                        text: op.text,
                    };
                },
            );
            model.applyEdits(edits);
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
    } finally {
        applyingRef.current = false;
    }
}

function applyMinimalSplice(yText: Y.Text, nextText: string): void {
    const current = yText.toJSON();
    if (current === nextText) {
        return;
    }
    let start = 0;
    const minLen = Math.min(current.length, nextText.length);
    while (
        start < minLen &&
        current.charCodeAt(start) === nextText.charCodeAt(start)
    ) {
        start++;
    }
    let curEnd = current.length;
    let nextEnd = nextText.length;
    while (
        curEnd > start &&
        nextEnd > start &&
        current.charCodeAt(curEnd - 1) === nextText.charCodeAt(nextEnd - 1)
    ) {
        curEnd--;
        nextEnd--;
    }
    if (curEnd > start) {
        yText.delete(start, curEnd - start);
    }
    if (nextEnd > start) {
        yText.insert(start, nextText.slice(start, nextEnd));
    }
}

function applyLocalChangesToYText(
    doc: Y.Doc,
    yText: Y.Text,
    changes: readonly PendingLocalChange[],
    expectedText: string | null,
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
                if (change.text.length > 0) {
                    yText.insert(change.rangeOffset, change.text);
                }
            }
        }
        if (expectedText !== null && yText.toJSON() !== expectedText) {
            applyMinimalSplice(yText, expectedText);
        }
    }, LOCAL_ORIGIN);
}

interface UseSessionEditorSyncParams {
    editor: editor.IStandaloneCodeEditor | null;
    monaco: Monaco | null;
    currentFile: string | undefined;
    openFiles: readonly string[];
    /** Update React buffer content directly without triggering a local Yjs echo. */
    onRemoteBufferContent?: (absPath: string, content: string) => void;
    /** Inform `useBufferModels` that the model now holds `content`. */
    onModelSynced?: (content: string) => void;
}

/**
 * Bridges Monaco with the active multiplayer session via per-file Yjs docs:
 * - Ships local Monaco edits as native Yjs binary updates to Main.
 * - Applies remote Yjs updates atomically to the matching Monaco model and
 *   keeps background open tabs in sync.
 * - Broadcasts local cursor/selection and renders remote peer cursors/selections.
 */
export function useSessionEditorSync({
    editor,
    monaco,
    currentFile,
    openFiles,
    onRemoteBufferContent,
    onModelSynced,
}: UseSessionEditorSyncParams): void {
    const { snapshot } = useSyncExternalStore(
        subscribeSessionBridge,
        getSessionBridgeState,
    );
    const connected = snapshot.status === 'connected';
    const applyingRemoteRef = useRef(false);
    const docsRef = useRef(new Map<string, RendererDocEntry>());
    const lastStyleKeyRef = useRef('');

    const getModelForRelPath = useEffectEvent(
        (
            relPath: string,
        ): { absPath: string; model: editor.ITextModel | null } | null => {
            const absPath = fromSessionBufferPath(relPath);
            if (!absPath) {
                return null;
            }
            if (!monaco) {
                return { absPath, model: null };
            }
            const model = monaco.editor.getModel(
                monaco.Uri.parse(formatPath(absPath)),
            );
            return {
                absPath,
                model: model && !model.isDisposed() ? model : null,
            };
        },
    );

    const handleObservedRemoteDelta = useEffectEvent(
        (relPath: string, delta: Y.YTextEvent['delta'], fullText: string) => {
            const resolved = getModelForRelPath(relPath);
            if (!resolved) {
                return;
            }
            const { absPath, model } = resolved;
            if (model && monaco) {
                applyYDeltaToModel(
                    monaco,
                    model,
                    delta,
                    fullText,
                    applyingRemoteRef,
                );
                if (editor?.getModel() === model) {
                    onModelSynced?.(fullText);
                }
            }
            onRemoteBufferContent?.(absPath, fullText);
        },
    );

    const ensureDoc = useEffectEvent((relPath: string): RendererDocEntry => {
        const existing = docsRef.current.get(relPath);
        if (existing && !existing.disposed) {
            return existing;
        }
        const doc = new Y.Doc();
        const text = doc.getText('content');
        const entry: RendererDocEntry = {
            disposed: false,
            doc,
            hydrated: false,
            pendingLocal: [],
            pendingRemote: [],
            text,
        };
        doc.on('update', (update: Uint8Array, origin: unknown) => {
            if (origin === LOCAL_ORIGIN && isInMultiplayerSession()) {
                void electronAPI.session.applyYjsUpdate(relPath, update);
            }
        });
        text.observe((yEvent, tx) => {
            if (tx.origin === LOCAL_ORIGIN || tx.origin === HYDRATE_ORIGIN) {
                return;
            }
            handleObservedRemoteDelta(relPath, yEvent.delta, text.toJSON());
        });
        docsRef.current.set(relPath, entry);

        void electronAPI.session
            .getDocState(relPath)
            .then((state) => {
                if (
                    entry.disposed ||
                    !isInMultiplayerSession() ||
                    docsRef.current.get(relPath) !== entry
                ) {
                    return;
                }
                if (state && state.byteLength > 0) {
                    Y.applyUpdate(entry.doc, state, HYDRATE_ORIGIN);
                }
                entry.hydrated = true;

                const resolved = getModelForRelPath(relPath);
                if (entry.pendingLocal.length > 0) {
                    const batches = entry.pendingLocal.splice(0);
                    const modelText = resolved?.model
                        ? normalizeLf(resolved.model.getValue())
                        : null;
                    for (let i = 0; i < batches.length; i++) {
                        const isLast = i === batches.length - 1;
                        applyLocalChangesToYText(
                            entry.doc,
                            entry.text,
                            batches[i],
                            isLast ? modelText : null,
                        );
                    }
                } else if (state && state.byteLength > 0 && resolved) {
                    const hydratedText = entry.text.toJSON();
                    if (
                        resolved.model &&
                        normalizeLf(resolved.model.getValue()) !== hydratedText
                    ) {
                        replaceModelText(
                            resolved.model,
                            hydratedText,
                            applyingRemoteRef,
                        );
                        if (editor?.getModel() === resolved.model) {
                            onModelSynced?.(hydratedText);
                        }
                        onRemoteBufferContent?.(resolved.absPath, hydratedText);
                    }
                }

                if (entry.pendingRemote.length > 0) {
                    const queued = entry.pendingRemote.splice(0);
                    for (const update of queued) {
                        Y.applyUpdate(entry.doc, update, REMOTE_ORIGIN);
                    }
                }
            })
            .catch(() => {
                if (!entry.disposed) {
                    entry.hydrated = true;
                }
            });

        return entry;
    });

    // Dispose per-file Yjs docs when leaving a session or unmounting.
    useEffect(() => {
        if (connected) {
            return;
        }
        disposeAllDocs(docsRef.current);
        syncRemoteCursorStyles([], lastStyleKeyRef);
    }, [connected]);

    useEffect(
        () => () => {
            disposeAllDocs(docsRef.current);
            syncRemoteCursorStyles([], lastStyleKeyRef);
        },
        [],
    );

    // Dispose renderer Yjs docs for closed files and pre-hydrate open session files.
    useEffect(() => {
        if (!connected) {
            return;
        }
        const openRelPaths = new Set<string>();
        for (const fileId of openFiles) {
            const rel = toSessionBufferPath(fileId);
            if (rel) {
                openRelPaths.add(rel);
                ensureDoc(rel);
            }
        }
        pruneClosedDocs(docsRef.current, openRelPaths);
    }, [connected, openFiles]);

    // 1. Capture local Monaco edits and apply them to the file's Yjs doc.
    useEffect(() => {
        if (!editor || !monaco || !connected) {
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
            const relPath = modelUriToSessionBufferPath(model.uri);
            if (relPath) {
                setModelLfQuietly(monaco, model, applyingRemoteRef);
                ensureDoc(relPath);
            }
            modelDisposable = model.onDidChangeContent((event) => {
                if (applyingRemoteRef.current || !isInMultiplayerSession()) {
                    return;
                }
                const targetRel = modelUriToSessionBufferPath(model.uri);
                if (!targetRel) {
                    return;
                }
                const changes: PendingLocalChange[] = event.changes.map(
                    (c) => ({
                        rangeLength: c.rangeLength,
                        rangeOffset: c.rangeOffset,
                        text: normalizeLf(c.text),
                    }),
                );
                if (changes.length === 0) {
                    return;
                }
                const entry = ensureDoc(targetRel);
                if (!entry.hydrated) {
                    entry.pendingLocal.push(changes);
                    return;
                }
                applyLocalChangesToYText(
                    entry.doc,
                    entry.text,
                    changes,
                    normalizeLf(model.getValue()),
                );
            });
        };

        attachToModel();
        const swapDisposable = editor.onDidChangeModel(attachToModel);
        return () => {
            modelDisposable?.dispose();
            swapDisposable.dispose();
        };
    }, [editor, monaco, connected]);

    // 2. Apply incoming remote Yjs binary updates to the matching doc & model.
    const applyRemoteYjsUpdate = useEffectEvent(
        (event: SessionYjsUpdateEvent) => {
            const entry = ensureDoc(event.filePath);
            const update =
                event.update instanceof Uint8Array
                    ? event.update
                    : new Uint8Array(event.update);
            if (!entry.hydrated) {
                entry.pendingRemote.push(update);
                return;
            }
            Y.applyUpdate(entry.doc, update, REMOTE_ORIGIN);
        },
    );

    useEffect(() => {
        if (!connected) {
            return;
        }
        return electronAPI.session.onYjsUpdate((ev) =>
            applyRemoteYjsUpdate(ev),
        );
    }, [connected]);

    // 3. Broadcast local cursor/selection (throttled) and clear on leave/switch.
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
            const relPath = modelUriToSessionBufferPath(model?.uri);
            if (!sel || !relPath) {
                latestPayload = null;
                if (timer) {
                    clearTimeout(timer);
                    timer = null;
                }
                if (isInMultiplayerSession()) {
                    void electronAPI.session.updateCursor(null);
                }
                return;
            }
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
            if (isInMultiplayerSession()) {
                void electronAPI.session.updateCursor(null);
            }
        };
    }, [editor, connected]);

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
            syncRemoteCursorStyles([], lastStyleKeyRef);
            return;
        }
        syncRemoteCursorStyles(snapshot.peers, lastStyleKeyRef);
        const model = editor.getModel();
        const relPath =
            modelUriToSessionBufferPath(model?.uri) ??
            toSessionBufferPath(currentFile);
        if (
            !model ||
            !relPath ||
            modelUriToSessionBufferPath(model.uri) !== relPath
        ) {
            decorationsRef.current?.clear();
            return;
        }
        const matchingPeers = snapshot.peers.filter(
            (peer) =>
                peer.id !== snapshot.selfId &&
                peer.cursor &&
                peer.cursor.filePath === relPath,
        );
        if (matchingPeers.length === 0) {
            decorationsRef.current?.clear();
            return;
        }

        const LABEL_HEADROOM_PX = 18;
        let lastPlacementKey = '';

        const renderDecorations = (force: boolean) => {
            if (model.isDisposed()) {
                return;
            }
            const scrollTop = editor.getScrollTop();
            const decorations: editor.IModelDeltaDecoration[] = [];
            const placementParts: string[] = [];
            for (const peer of matchingPeers) {
                const cursor = peer.cursor!;
                const id = safeCssId(peer.id);
                const pos = model.validatePosition({
                    column: cursor.column,
                    lineNumber: cursor.lineNumber,
                });
                const below =
                    editor.getTopForLineNumber(pos.lineNumber) - scrollTop <
                    LABEL_HEADROOM_PX;
                placementParts.push(`${id}:${below ? 'b' : 'a'}`);
                decorations.push({
                    options: {
                        afterContentClassName: below
                            ? `remote-caret-${id} remote-caret-below`
                            : `remote-caret-${id}`,
                        stickiness:
                            monaco.editor.TrackedRangeStickiness
                                .NeverGrowsWhenTypingAtEdges,
                    },
                    range: new monaco.Range(
                        pos.lineNumber,
                        pos.column,
                        pos.lineNumber,
                        pos.column,
                    ),
                });
                if (cursor.selection) {
                    const clamped = model.validateRange(
                        new monaco.Range(
                            cursor.selection.startLineNumber,
                            cursor.selection.startColumn,
                            cursor.selection.endLineNumber,
                            cursor.selection.endColumn,
                        ),
                    );
                    decorations.push({
                        options: {
                            className: `remote-selection-${id}`,
                            stickiness:
                                monaco.editor.TrackedRangeStickiness
                                    .NeverGrowsWhenTypingAtEdges,
                        },
                        range: clamped,
                    });
                }
            }
            const nextPlacementKey = placementParts.join(',');
            if (!force && nextPlacementKey === lastPlacementKey) {
                return;
            }
            lastPlacementKey = nextPlacementKey;
            if (!decorationsRef.current) {
                decorationsRef.current = editor.createDecorationsCollection([]);
            }
            decorationsRef.current.set(decorations);
        };

        renderDecorations(true);
        const scrollSub = editor.onDidScrollChange(() =>
            renderDecorations(false),
        );
        return () => {
            scrollSub.dispose();
        };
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
