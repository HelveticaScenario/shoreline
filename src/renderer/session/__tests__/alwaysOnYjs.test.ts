import { describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { WorkspaceDocStore } from '../../../main/session/workspaceDoc';
import { YjsModelBinding } from '../yjsModelBinding';
import type { BindableTextModel, LocalContentChange } from '../yjsModelOps';

class FakeTextModel implements BindableTextModel {
    private text: string;
    private eol: '\n' | '\r\n' = '\n';
    private disposed = false;

    constructor(initial: string) {
        this.text = initial;
    }

    isDisposed(): boolean {
        return this.disposed;
    }

    getEOL(): string {
        return this.eol;
    }

    setEOL(eol: number): void {
        this.eol = eol === 0 ? '\n' : '\r\n';
    }

    getValue(): string {
        return this.text;
    }

    getFullModelRange() {
        const end = this.getPositionAt(this.text.length);
        return {
            endColumn: end.column,
            endLineNumber: end.lineNumber,
            startColumn: 1,
            startLineNumber: 1,
        };
    }

    getPositionAt(offset: number): { lineNumber: number; column: number } {
        const clamped = Math.max(0, Math.min(offset, this.text.length));
        let lineNumber = 1;
        let lastNl = -1;
        for (let i = 0; i < clamped; i++) {
            if (this.text[i] === '\n') {
                lineNumber++;
                lastNl = i;
            }
        }
        return { column: clamped - lastNl, lineNumber };
    }

    applyEdits(
        operations: Array<{
            range: {
                startLineNumber: number;
                startColumn: number;
                endLineNumber: number;
                endColumn: number;
            };
            text: string;
        }>,
    ): void {
        const offsetAt = (line: number, col: number): number => {
            let curLine = 1;
            let idx = 0;
            while (curLine < line && idx < this.text.length) {
                if (this.text[idx] === '\n') {
                    curLine++;
                }
                idx++;
            }
            return Math.min(this.text.length, idx + col - 1);
        };
        const sorted = [...operations].sort(
            (a, b) =>
                offsetAt(b.range.startLineNumber, b.range.startColumn) -
                offsetAt(a.range.startLineNumber, a.range.startColumn),
        );
        for (const op of sorted) {
            const start = offsetAt(
                op.range.startLineNumber,
                op.range.startColumn,
            );
            const end = offsetAt(op.range.endLineNumber, op.range.endColumn);
            this.text =
                this.text.slice(0, start) + op.text + this.text.slice(end);
        }
    }

    /** Simulate a local Monaco edit and return the matching content change event. */
    localReplace(
        offset: number,
        length: number,
        text: string,
    ): LocalContentChange[] {
        this.text =
            this.text.slice(0, offset) +
            text +
            this.text.slice(offset + length);
        return [{ rangeLength: length, rangeOffset: offset, text }];
    }
}

describe('Always-on Yjs CRDT buffers (Zed-style)', () => {
    it('supports solo editing, undo/redo, and stable Y.RelativePosition anchors without a session', () => {
        const model = new FakeTextModel('bass: $saw("c2")\nlead: $sine("e4")');
        const sendUpdate = vi.fn();
        const remoteEvents: string[] = [];

        const binding = new YjsModelBinding({
            alwaysOn: true,
            closeFile: vi.fn(),
            eolLf: 0,
            getDocState: vi.fn().mockResolvedValue(null),
            getModel: (key) => (key === '/song.sl' ? model : null),
            isActiveModel: (m) => m === model,
            isConnected: () => false,
            onModelSynced: vi.fn(),
            onRemoteContent: (_key, content) => remoteEvents.push(content),
            openFile: vi.fn(),
            sendUpdate,
        });

        binding.attachModel('/song.sl', model);
        expect(binding.getText('/song.sl')).toBe(
            'bass: $saw("c2")\nlead: $sine("e4")',
        );
        // Initial hydration must NOT create an undo step.
        expect(binding.undo('/song.sl')).toBe(false);

        // Anchor the start of `lead:` before editing above it.
        const leadAnchor = binding.encodeRelPos(
            '/song.sl',
            model.getValue().indexOf('lead:'),
        );
        expect(leadAnchor).toBeDefined();

        // Edit line 1 (`c2` -> `g2` + comment line above).
        const ch = model.localReplace(0, 0, '// intro\n');
        binding.applyLocalChanges('/song.sl', ch);
        expect(sendUpdate).not.toHaveBeenCalled();

        // Anchor automatically tracks `lead:` across insertions above it.
        const resolved = binding.resolveRelPos('/song.sl', leadAnchor);
        expect(resolved).toBe(model.getValue().indexOf('lead:'));

        // Solo Y.UndoManager undoes and redoes cleanly.
        expect(binding.undo('/song.sl')).toBe(true);
        expect(model.getValue()).toBe('bass: $saw("c2")\nlead: $sine("e4")');
        expect(remoteEvents.at(-1)).toBe('bass: $saw("c2")\nlead: $sine("e4")');
        expect(binding.redo('/song.sl')).toBe(true);
        expect(model.getValue()).toBe(
            '// intro\nbass: $saw("c2")\nlead: $sine("e4")',
        );
    });

    it('coalesces multi-step EditGesture writes into one Y.UndoManager step', () => {
        const model = new FakeTextModel('bass: $saw("c2").lpf(1.0)');
        const binding = new YjsModelBinding({
            alwaysOn: true,
            closeFile: vi.fn(),
            eolLf: 0,
            getDocState: vi.fn().mockResolvedValue(null),
            getModel: (key) => (key === '/song.sl' ? model : null),
            isActiveModel: (m) => m === model,
            isConnected: () => false,
            onModelSynced: vi.fn(),
            onRemoteContent: vi.fn(),
            openFile: vi.fn(),
            sendUpdate: vi.fn(),
        });

        binding.attachModel('/song.sl', model);

        // First gesture: drag `1.0` -> `2.0` -> `3.0` -> `4.0`.
        const values = ['2.0', '3.0', '4.0'];
        values.forEach((next, idx) => {
            binding.runInGesture('/song.sl', idx > 0, () => {
                const start = model.getValue().indexOf('lpf(') + 4;
                const ch = model.localReplace(start, 3, next);
                binding.applyLocalChanges('/song.sl', ch);
            });
        });
        binding.stopUndoCapturing('/song.sl');
        expect(model.getValue()).toBe('bass: $saw("c2").lpf(4.0)');

        // One single undo restores all the way back to `1.0`!
        expect(binding.undo('/song.sl')).toBe(true);
        expect(model.getValue()).toBe('bass: $saw("c2").lpf(1.0)');
        expect(binding.undo('/song.sl')).toBe(false);
    });

    it('transitions Solo -> Host seamlessly, preserving solo undo history and avoiding CRDT duplication', async () => {
        const model = new FakeTextModel('bass: $saw("c2")');
        let connected = false;
        const sentUpdates: Uint8Array[] = [];

        const hostStore = new WorkspaceDocStore({
            onNetworkUpdate: vi.fn(),
            onRendererUpdate: vi.fn(),
        });

        const binding = new YjsModelBinding({
            alwaysOn: true,
            closeFile: vi.fn(),
            eolLf: 0,
            getDocState: async () => hostStore.encodeState('song.sl'),
            getModel: (key) => (key === '/ws/song.sl' ? model : null),
            isActiveModel: (m) => m === model,
            isConnected: () => connected,
            isSessionDoc: (key) => key.startsWith('/ws/'),
            onModelSynced: vi.fn(),
            onRemoteContent: vi.fn(),
            openFile: vi.fn(),
            sendUpdate: (_key, update) => {
                sentUpdates.push(update);
                hostStore.applyLocalRendererUpdate('song.sl', update);
            },
        });

        // 1. User edits solo before starting Host session.
        binding.attachModel('/ws/song.sl', model);
        const ch1 = model.localReplace(12, 2, 'd2');
        binding.applyLocalChanges('/ws/song.sl', ch1);
        expect(model.getValue()).toBe('bass: $saw("d2")');

        // 2. Host starts session seeding WorkspaceDocStore with solo Yjs state.
        const seededState = binding.encodeState('/ws/song.sl');
        expect(seededState).toBeInstanceOf(Uint8Array);
        hostStore.ensureDoc('song.sl', model.getValue(), seededState!);

        // 3. Renderer attaches to live session.
        connected = true;
        binding.attachSession();
        await Promise.resolve();
        await Promise.resolve();

        // Zero text duplication!
        expect(model.getValue()).toBe('bass: $saw("d2")');
        expect(hostStore.getContent('song.sl')).toBe('bass: $saw("d2")');

        // Solo undo STILL works across the session transition and propagates to Host!
        expect(binding.undo('/ws/song.sl')).toBe(true);
        expect(model.getValue()).toBe('bass: $saw("c2")');
        expect(hostStore.getContent('song.sl')).toBe('bass: $saw("c2")');
        expect(sentUpdates.length).toBeGreaterThan(0);

        // 4. Disconnecting returns cleanly to solo mode keeping local Y.Doc alive.
        connected = false;
        binding.detachSession();
        expect(binding.redo('/ws/song.sl')).toBe(true);
        expect(model.getValue()).toBe('bass: $saw("d2")');
    });

    it('replaces local doc cleanly without duplicating text when joining an unrelated remote session doc', async () => {
        const model = new FakeTextModel('bass: $saw("c2")');
        let connected = false;

        const remoteDoc = new Y.Doc();
        remoteDoc.getText('content').insert(0, 'bass: $saw("c2")');
        const remoteState = Y.encodeStateAsUpdate(remoteDoc);

        const binding = new YjsModelBinding({
            alwaysOn: true,
            closeFile: vi.fn(),
            eolLf: 0,
            getDocState: async () => remoteState,
            getModel: (key) => (key === '/ws/song.sl' ? model : null),
            isActiveModel: (m) => m === model,
            isConnected: () => connected,
            isSessionDoc: (key) => key.startsWith('/ws/'),
            onModelSynced: vi.fn(),
            onRemoteContent: vi.fn(),
            openFile: vi.fn(),
            sendUpdate: vi.fn(),
        });

        binding.attachModel('/ws/song.sl', model);
        connected = true;
        binding.attachSession();
        await Promise.resolve();
        await Promise.resolve();

        // Must NOT become `bass: $saw("c2")bass: $saw("c2")`!
        expect(model.getValue()).toBe('bass: $saw("c2")');
        expect(binding.getText('/ws/song.sl')).toBe('bass: $saw("c2")');
        remoteDoc.destroy();
    });

    it('keeps non-workspace buffers local-only while connected to a session', () => {
        const untitled = new FakeTextModel('lead: $sine("a4")');
        const sendUpdate = vi.fn();

        const binding = new YjsModelBinding({
            alwaysOn: true,
            closeFile: vi.fn(),
            eolLf: 0,
            getDocState: vi.fn().mockResolvedValue(null),
            getModel: (key) => (key === 'untitled:1' ? untitled : null),
            isActiveModel: (m) => m === untitled,
            isConnected: () => true,
            isSessionDoc: (key) => key.startsWith('/ws/'),
            onModelSynced: vi.fn(),
            onRemoteContent: vi.fn(),
            openFile: vi.fn(),
            sendUpdate,
        });

        binding.attachModel('untitled:1', untitled);
        const ch = untitled.localReplace(13, 2, 'b4');
        binding.applyLocalChanges('untitled:1', ch);
        expect(sendUpdate).not.toHaveBeenCalled();
        expect(binding.undo('untitled:1')).toBe(true);
        expect(untitled.getValue()).toBe('lead: $sine("a4")');
    });

    it('never wipes unvisited background tabs to empty string in solo mode', () => {
        let model: FakeTextModel | null = null;
        const binding = new YjsModelBinding({
            alwaysOn: true,
            closeFile: vi.fn(),
            eolLf: 0,
            getDocState: vi.fn().mockResolvedValue(null),
            getModel: (key) => (key === '/bg.sl' ? model : null),
            isActiveModel: (m) => m === model,
            isConnected: () => false,
            onModelSynced: vi.fn(),
            onRemoteContent: vi.fn(),
            openFile: vi.fn(),
            sendUpdate: vi.fn(),
        });

        // Tab is open in `openFiles`, but Monaco hasn't created its model yet.
        binding.syncOpenFiles(new Set(['/bg.sl']));
        expect(binding.hasDoc('/bg.sl')).toBe(false);
        expect(binding.encodeState('/bg.sl', 'bass: $saw("c2")')).toBeNull();

        // User later switches to `/bg.sl`, creating its Monaco model.
        model = new FakeTextModel('bass: $saw("c2")');
        binding.attachModel('/bg.sl', model);
        expect(model.getValue()).toBe('bass: $saw("c2")');
        expect(binding.getText('/bg.sl')).toBe('bass: $saw("c2")');
    });

    it('pushes local edits typed between host() and attachSession(), and prevents duplication on reconnect', async () => {
        const model = new FakeTextModel('bass: $saw("c2")');
        let connected = false;
        const hostStore = new WorkspaceDocStore({
            onNetworkUpdate: vi.fn(),
            onRendererUpdate: vi.fn(),
        });

        const binding = new YjsModelBinding({
            alwaysOn: true,
            closeFile: vi.fn(),
            eolLf: 0,
            getDocState: async () => hostStore.encodeState('song.sl'),
            getModel: (key) => (key === '/ws/song.sl' ? model : null),
            isActiveModel: (m) => m === model,
            isConnected: () => connected,
            isSessionDoc: (key) => key.startsWith('/ws/'),
            onModelSynced: vi.fn(),
            onRemoteContent: vi.fn(),
            openFile: vi.fn(),
            sendUpdate: (_key, update) => {
                hostStore.applyLocalRendererUpdate('song.sl', update);
            },
        });

        binding.attachModel('/ws/song.sl', model);
        const seeded = binding.encodeState('/ws/song.sl', model.getValue());
        hostStore.ensureDoc('song.sl', model.getValue(), seeded!);

        // User types WHILE swarm is starting (after encodeState, before attachSession).
        const inFlight = model.localReplace(12, 2, 'e2');
        binding.applyLocalChanges('/ws/song.sl', inFlight);
        expect(hostStore.getContent('song.sl')).toBe('bass: $saw("c2")');

        // Session connects: state-vector diff pushes the in-flight edit to Host!
        connected = true;
        binding.attachSession();
        await Promise.resolve();
        await Promise.resolve();
        expect(model.getValue()).toBe('bass: $saw("e2")');
        expect(hostStore.getContent('song.sl')).toBe('bass: $saw("e2")');

        // Disconnect, then reconnect to a brand-new unrelated Host doc with same text.
        connected = false;
        binding.detachSession();

        const freshDoc = new Y.Doc();
        freshDoc.getText('content').insert(0, 'bass: $saw("e2")');
        const freshState = Y.encodeStateAsUpdate(freshDoc);
        hostStore.delete('song.sl');
        hostStore.ensureDoc('song.sl', 'bass: $saw("e2")', freshState);

        connected = true;
        binding.attachSession();
        await Promise.resolve();
        await Promise.resolve();
        expect(model.getValue()).toBe('bass: $saw("e2")');
        freshDoc.destroy();
    });

    it('isolates typing edits from EditGesture undo steps and falls back on stale/corrupt yjsState', () => {
        const model = new FakeTextModel('bass: $saw("c2").lpf(1.0)');
        const binding = new YjsModelBinding({
            alwaysOn: true,
            closeFile: vi.fn(),
            eolLf: 0,
            getDocState: vi.fn().mockResolvedValue(null),
            getModel: (key) => (key === '/song.sl' ? model : null),
            isActiveModel: (m) => m === model,
            isConnected: () => false,
            onModelSynced: vi.fn(),
            onRemoteContent: vi.fn(),
            openFile: vi.fn(),
            sendUpdate: vi.fn(),
        });

        binding.attachModel('/song.sl', model);

        // Gesture drag write 1 -> write 2.
        binding.runInGesture('/song.sl', false, () => {
            const start = model.getValue().indexOf('1.0');
            binding.applyLocalChanges(
                '/song.sl',
                model.localReplace(start, 3, '2.0'),
            );
        });
        binding.runInGesture('/song.sl', true, () => {
            const start = model.getValue().indexOf('2.0');
            binding.applyLocalChanges(
                '/song.sl',
                model.localReplace(start, 3, '3.0'),
            );
        });

        // User types immediately without waiting for `end()` — must be its own undo step!
        binding.applyLocalChanges('/song.sl', model.localReplace(0, 0, '// '));
        expect(model.getValue()).toBe('// bass: $saw("c2").lpf(3.0)');

        // Undo 1 reverts ONLY typing, keeping the gesture result `3.0`.
        expect(binding.undo('/song.sl')).toBe(true);
        expect(model.getValue()).toBe('bass: $saw("c2").lpf(3.0)');
        // Undo 2 reverts the entire gesture back to `1.0`.
        expect(binding.undo('/song.sl')).toBe(true);
        expect(model.getValue()).toBe('bass: $saw("c2").lpf(1.0)');

        // `encodeState` returns null when expectedContent drifted (e.g. diskChanged).
        expect(binding.encodeState('/song.sl', 'different on disk')).toBeNull();

        // Corrupt yjsState falls back to initialContent cleanly in WorkspaceDocStore.
        const store = new WorkspaceDocStore({
            onNetworkUpdate: vi.fn(),
            onRendererUpdate: vi.fn(),
        });
        store.ensureDoc(
            'corrupt.sl',
            'lead: $sine("a4")',
            new Uint8Array([255, 255, 255]),
        );
        expect(store.getContent('corrupt.sl')).toBe('lead: $sine("a4")');
    });

    it('keeps keystrokes typed while a solo doc binds to a session, whether the state merges in a remote edit or the fetch fails', async () => {
        const hostStore = new WorkspaceDocStore({
            onNetworkUpdate: vi.fn(),
            onRendererUpdate: vi.fn(),
        });
        let failFetch = false;
        let releaseFetch: () => void = () => {};
        const model = new FakeTextModel('abc');
        let connected = false;
        const binding = new YjsModelBinding({
            alwaysOn: true,
            closeFile: vi.fn(),
            eolLf: 0,
            getDocState: async () => {
                await new Promise<void>((resolve) => {
                    releaseFetch = resolve;
                });
                if (failFetch) {
                    throw new Error('session dropped');
                }
                return hostStore.encodeState('song.sl');
            },
            getModel: (key) => (key === '/ws/song.sl' ? model : null),
            isActiveModel: (m) => m === model,
            isConnected: () => connected,
            isSessionDoc: (key) => key.startsWith('/ws/'),
            onModelSynced: vi.fn(),
            onRemoteContent: vi.fn(),
            openFile: vi.fn(),
            sendUpdate: (_key, update) => {
                hostStore.applyLocalRendererUpdate('song.sl', update);
            },
        });
        binding.attachModel('/ws/song.sl', model);
        hostStore.ensureDoc(
            'song.sl',
            'abc',
            binding.encodeState('/ws/song.sl')!,
        );

        // The Host's state carries a remote edit the renderer has not seen.
        const peer = new Y.Doc();
        Y.applyUpdate(peer, hostStore.encodeState('song.sl')!);
        const peerUpdates: Uint8Array[] = [];
        peer.on('update', (u: Uint8Array) => peerUpdates.push(u));
        peer.getText('content').insert(0, '>');
        hostStore.applyLocalRendererUpdate('song.sl', peerUpdates[0]);

        connected = true;
        binding.attachSession();
        binding.applyLocalChanges(
            '/ws/song.sl',
            model.localReplace(3, 0, 'XY'),
        );
        releaseFetch();
        await new Promise((r) => setTimeout(r, 0));
        expect(model.getValue()).toBe('>abcXY');
        expect(hostStore.getContent('song.sl')).toBe('>abcXY');

        // A failed fetch leaves the doc in step with the model, so later
        // offsets still land where they were typed.
        connected = false;
        binding.detachSession();
        failFetch = true;
        connected = true;
        binding.attachSession();
        binding.applyLocalChanges('/ws/song.sl', model.localReplace(6, 0, 'Z'));
        releaseFetch();
        await new Promise((r) => setTimeout(r, 0));
        binding.applyLocalChanges('/ws/song.sl', model.localReplace(7, 0, '!'));
        expect(binding.getText('/ws/song.sl')).toBe('>abcXYZ!');
        expect(model.getValue()).toBe('>abcXYZ!');
        peer.destroy();
    });
});
