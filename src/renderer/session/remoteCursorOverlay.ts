import type { editor, IRange } from 'monaco-editor';
import type { RemoteCursorState, SessionPeer } from '../../shared/sessionTypes';
import { tokens } from '../design';
import type { Monaco } from '../hooks/useCustomMonaco';
import {
    getSessionBridgeState,
    getSessionCursors,
    modelUriToSessionBufferPath,
    subscribeSessionBridge,
    subscribeSessionCursors,
} from './sessionBridge';
import type { YjsModelBinding } from './yjsModelBinding';

const STYLE_ELEMENT_ID = 'shoreline-remote-cursors-style';
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const FALLBACK_PEER_COLOR = tokens.color.session.fallbackPeer;

function safeCssId(peerId: string): string {
    return peerId.replace(/[^a-zA-Z0-9_-]/g, '_');
}

function sanitizeColor(color: string): string {
    return HEX_COLOR_RE.test(color) ? color : FALLBACK_PEER_COLOR;
}

class PeerLabelWidget implements editor.IContentWidget {
    readonly allowEditorOverflow = false;
    readonly suppressMouseDown = true;

    private readonly domNode: HTMLSpanElement;
    private position: editor.IContentWidgetPosition | null = null;

    constructor(
        private readonly peerId: string,
        private readonly monaco: Monaco,
    ) {
        const el = document.createElement('span');
        el.className = 'shoreline-remote-cursor-label';
        el.style.cssText = [
            `color: ${tokens.color.session.ink}`,
            'font-size: var(--text-sm)',
            'font-weight: 600',
            'line-height: 14px',
            'padding: 0 var(--space-1)',
            'border-radius: var(--radius-sm)',
            'white-space: nowrap',
            'pointer-events: none',
            'user-select: none',
            'display: inline-block',
        ].join(';');
        this.domNode = el;
    }

    getId(): string {
        return `shoreline.remoteCursor.${this.peerId}`;
    }

    getDomNode(): HTMLElement {
        return this.domNode;
    }

    getPosition(): editor.IContentWidgetPosition | null {
        return this.position;
    }

    update(
        name: string,
        color: string,
        lineNumber: number,
        column: number,
    ): void {
        this.domNode.textContent = name || 'Peer';
        this.domNode.style.backgroundColor = sanitizeColor(color);
        this.position = {
            position: { column, lineNumber },
            preference:
                lineNumber <= 1
                    ? [
                          this.monaco.editor.ContentWidgetPositionPreference
                              .BELOW,
                          this.monaco.editor.ContentWidgetPositionPreference
                              .ABOVE,
                      ]
                    : [
                          this.monaco.editor.ContentWidgetPositionPreference
                              .ABOVE,
                          this.monaco.editor.ContentWidgetPositionPreference
                              .BELOW,
                      ],
        };
    }
}

/**
 * Renders remote peers' carets, selections, and auto-flipping name badges in
 * Monaco directly from `sessionBridge`'s dedicated cursor store (zero React
 * re-renders on peer cursor moves).
 *
 * Uses Monaco's built-in `IContentWidget` (`ABOVE` / `BELOW`) for name pills
 * and resolves `Y.RelativePosition` anchors so carets track concurrent edits.
 */
export class RemoteCursorOverlay {
    private static activeInstances = 0;
    private readonly decorations: editor.IEditorDecorationsCollection;
    private readonly widgets = new Map<string, PeerLabelWidget>();
    private readonly disposables: Array<() => void> = [];
    private lastStyleKey = '';

    constructor(
        private readonly editorInstance: editor.IStandaloneCodeEditor,
        private readonly monaco: Monaco,
        private readonly binding: Pick<YjsModelBinding, 'resolveRelPos'>,
    ) {
        RemoteCursorOverlay.activeInstances += 1;
        this.decorations = editorInstance.createDecorationsCollection([]);

        this.disposables.push(
            subscribeSessionCursors(() => this.render()),
            subscribeSessionBridge(() => this.render()),
        );
        const modelSub = editorInstance.onDidChangeModel(() => {
            this.render();
        });
        this.disposables.push(() => modelSub.dispose());
        this.render();
    }

    private syncStyles(peers: readonly SessionPeer[]): void {
        if (typeof document === 'undefined') {
            return;
        }
        let styleEl = document.getElementById(
            STYLE_ELEMENT_ID,
        ) as HTMLStyleElement | null;
        const nextKey = peers.map((p) => `${p.id}\0${p.color}`).join('\n');
        if (
            nextKey === this.lastStyleKey &&
            (peers.length === 0 || (styleEl && styleEl.textContent !== ''))
        ) {
            return;
        }
        this.lastStyleKey = nextKey;

        if (peers.length === 0) {
            if (styleEl && RemoteCursorOverlay.activeInstances <= 1) {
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
            rules.push(
                `.remote-selection-${id} { background-color: color-mix(in srgb, ${color} 26%, transparent); border-radius: var(--radius-xs); }`,
                `.remote-caret-${id} { border-left: 2px solid ${color}; margin-left: -1px; margin-right: -1px; }`,
            );
        }
        styleEl.textContent = rules.join('\n');
    }

    private resolvePosition(
        model: editor.ITextModel,
        relPath: string,
        cursor: RemoteCursorState,
    ): { lineNumber: number; column: number } {
        const offset = this.binding.resolveRelPos(relPath, cursor.relPos);
        if (offset !== null) {
            return model.getPositionAt(offset);
        }
        return model.validatePosition({
            column: cursor.column,
            lineNumber: cursor.lineNumber,
        });
    }

    private resolveSelectionRange(
        model: editor.ITextModel,
        relPath: string,
        cursor: RemoteCursorState,
    ): IRange | null {
        const startOffset = this.binding.resolveRelPos(
            relPath,
            cursor.selectionStartRelPos,
        );
        const endOffset = this.binding.resolveRelPos(
            relPath,
            cursor.selectionEndRelPos,
        );
        if (startOffset !== null && endOffset !== null) {
            if (startOffset === endOffset) {
                return null;
            }
            const a = model.getPositionAt(Math.min(startOffset, endOffset));
            const b = model.getPositionAt(Math.max(startOffset, endOffset));
            return new this.monaco.Range(
                a.lineNumber,
                a.column,
                b.lineNumber,
                b.column,
            );
        }
        if (!cursor.selection) {
            return null;
        }
        return model.validateRange(
            new this.monaco.Range(
                cursor.selection.startLineNumber,
                cursor.selection.startColumn,
                cursor.selection.endLineNumber,
                cursor.selection.endColumn,
            ),
        );
    }

    render(): void {
        const { snapshot } = getSessionBridgeState();
        const connected = snapshot.status === 'connected';
        const model = this.editorInstance.getModel();
        const relPath =
            connected && model && !model.isDisposed()
                ? modelUriToSessionBufferPath(model.uri)
                : null;

        if (!connected || !model || !relPath) {
            this.clearVisuals();
            if (!connected) {
                this.syncStyles([]);
            }
            return;
        }

        this.syncStyles(snapshot.peers);
        const cursors = getSessionCursors();
        const decorations: editor.IModelDeltaDecoration[] = [];
        const activeWidgetIds = new Set<string>();

        for (const peer of snapshot.peers) {
            if (peer.id === snapshot.selfId) {
                continue;
            }
            const cursor = cursors.get(peer.id);
            if (!cursor || cursor.filePath !== relPath) {
                continue;
            }
            const id = safeCssId(peer.id);
            const pos = this.resolvePosition(model, relPath, cursor);
            decorations.push({
                options: {
                    afterContentClassName: `remote-caret-${id}`,
                    stickiness:
                        this.monaco.editor.TrackedRangeStickiness
                            .NeverGrowsWhenTypingAtEdges,
                },
                range: new this.monaco.Range(
                    pos.lineNumber,
                    pos.column,
                    pos.lineNumber,
                    pos.column,
                ),
            });

            const selRange = this.resolveSelectionRange(model, relPath, cursor);
            if (selRange) {
                decorations.push({
                    options: {
                        className: `remote-selection-${id}`,
                        stickiness:
                            this.monaco.editor.TrackedRangeStickiness
                                .NeverGrowsWhenTypingAtEdges,
                    },
                    range: selRange,
                });
            }

            let widget = this.widgets.get(peer.id);
            if (!widget) {
                widget = new PeerLabelWidget(peer.id, this.monaco);
                widget.update(
                    peer.name,
                    peer.color,
                    pos.lineNumber,
                    pos.column,
                );
                this.widgets.set(peer.id, widget);
                this.editorInstance.addContentWidget(widget);
            } else {
                widget.update(
                    peer.name,
                    peer.color,
                    pos.lineNumber,
                    pos.column,
                );
                this.editorInstance.layoutContentWidget(widget);
            }
            activeWidgetIds.add(peer.id);
        }

        for (const [peerId, widget] of [...this.widgets]) {
            if (!activeWidgetIds.has(peerId)) {
                this.editorInstance.removeContentWidget(widget);
                this.widgets.delete(peerId);
            }
        }
        this.decorations.set(decorations);
    }

    private clearVisuals(): void {
        this.decorations.clear();
        for (const widget of this.widgets.values()) {
            this.editorInstance.removeContentWidget(widget);
        }
        this.widgets.clear();
    }

    dispose(): void {
        for (const off of this.disposables) {
            off();
        }
        this.disposables.length = 0;
        this.clearVisuals();
        this.syncStyles([]);
        RemoteCursorOverlay.activeInstances = Math.max(
            0,
            RemoteCursorOverlay.activeInstances - 1,
        );
    }
}
