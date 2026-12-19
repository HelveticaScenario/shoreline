import { describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { YjsModelBinding } from '../yjsModelBinding';
import type { BindableTextModel, LocalContentChange } from '../yjsModelOps';

/** Minimal LF/CRLF-aware fake Monaco `ITextModel` for deterministic unit tests. */
class FakeTextModel implements BindableTextModel {
    private text: string;
    private eol: '\n' | '\r\n';
    private disposed = false;

    constructor(initial: string, eol: '\n' | '\r\n' = '\n') {
        this.text = initial;
        this.eol = eol;
    }

    isDisposed(): boolean {
        return this.disposed;
    }

    dispose(): void {
        this.disposed = true;
    }

    getEOL(): string {
        return this.eol;
    }

    setEOL(eol: number): void {
        this.eol = eol === 0 ? '\n' : '\r\n';
        this.text =
            this.eol === '\n'
                ? this.text.replace(/\r\n/g, '\n')
                : this.text.replace(/\r?\n/g, '\r\n');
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

    getOffsetAt(pos: { lineNumber: number; column: number }): number {
        let line = 1;
        let idx = 0;
        while (line < pos.lineNumber && idx < this.text.length) {
            if (this.text[idx] === '\n') {
                line++;
            }
            idx++;
        }
        return Math.min(this.text.length, idx + pos.column - 1);
    }

    applyEdits(
        operations: Array<{
            range: {
                startLineNumber: number;
                startColumn: number;
                endLineNumber: number;
                endColumn: number;
            };
            text: string | null;
        }>,
    ): void {
        const indexed = operations
            .map((op) => ({
                end: this.getOffsetAt({
                    column: op.range.endColumn,
                    lineNumber: op.range.endLineNumber,
                }),
                start: this.getOffsetAt({
                    column: op.range.startColumn,
                    lineNumber: op.range.startLineNumber,
                }),
                text: op.text ?? '',
            }))
            .sort((a, b) => b.start - a.start);
        for (const op of indexed) {
            this.text =
                this.text.slice(0, op.start) +
                op.text +
                this.text.slice(op.end);
        }
    }

    /** Simulate a local user edit and return the Monaco content change descriptor. */
    userEdit(
        rangeOffset: number,
        rangeLength: number,
        text: string,
    ): LocalContentChange {
        this.text =
            this.text.slice(0, rangeOffset) +
            text +
            this.text.slice(rangeOffset + rangeLength);
        return { rangeLength, rangeOffset, text };
    }
}

async function flushMicrotasks(): Promise<void> {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
}

describe('YjsModelBinding', () => {
    it('isolates per-user Cmd+Z undo/redo so local undo never deletes remote peer edits', async () => {
        const hostDoc = new Y.Doc();
        hostDoc.getText('content').insert(0, 'line1\nline2\n');
        const initialState = Y.encodeStateAsUpdate(hostDoc);

        const modelA = new FakeTextModel('line1\nline2\n');
        const sentUpdates: Uint8Array[] = [];

        const binding = new YjsModelBinding({
            closeFile: vi.fn(),
            eolLf: 0,
            getDocState: async () => initialState,
            getModel: (rel) => (rel === 'main.sl' ? modelA : null),
            isActiveModel: (m) => m === modelA,
            isConnected: () => true,
            onModelSynced: vi.fn(),
            onRemoteContent: vi.fn(),
            openFile: async () => ({
                content: 'line1\nline2\n',
                savedContent: 'line1\nline2\n',
                state: initialState,
            }),
            sendUpdate: (_rel, u) => {
                sentUpdates.push(u);
                Y.applyUpdate(hostDoc, u);
            },
        });

        binding.attachModel('main.sl', modelA);
        await flushMicrotasks();

        // Local user A inserts "LOCAL " at start of line 1.
        const changeA = modelA.userEdit(0, 0, 'LOCAL ');
        binding.applyLocalChanges('main.sl', [changeA]);
        expect(modelA.getValue()).toBe('LOCAL line1\nline2\n');

        // Remote peer B concurrently appends " REMOTE" at end of line 2.
        const peerB = new Y.Doc();
        Y.applyUpdate(peerB, Y.encodeStateAsUpdate(hostDoc));
        const peerText = peerB.getText('content');
        let remoteUpdate!: Uint8Array;
        peerB.on('update', (u) => {
            remoteUpdate = u;
        });
        peerText.insert(peerText.length - 1, ' REMOTE');
        binding.applyRemoteUpdate('main.sl', remoteUpdate);

        expect(modelA.getValue()).toBe('LOCAL line1\nline2 REMOTE\n');

        // Local user A presses Cmd+Z -> ONLY "LOCAL " is undone; " REMOTE" survives!
        expect(binding.undo('main.sl')).toBe(true);
        expect(modelA.getValue()).toBe('line1\nline2 REMOTE\n');

        // Redo restores "LOCAL " while keeping " REMOTE" intact.
        expect(binding.redo('main.sl')).toBe(true);
        expect(modelA.getValue()).toBe('LOCAL line1\nline2 REMOTE\n');
    });

    it('normalizes CRLF models to LF, tracks RelativePositions, hydrates background tabs, and prunes closed docs', async () => {
        const hostDoc = new Y.Doc();
        hostDoc.getText('content').insert(0, 'aaa\nbbb\n');
        const initialState = Y.encodeStateAsUpdate(hostDoc);

        const bgModel = new FakeTextModel('aaa\r\nbbb\r\n', '\r\n');
        let mounted = false;
        const closeFile = vi.fn();
        const onRemoteContent = vi.fn();

        const binding = new YjsModelBinding({
            closeFile,
            eolLf: 0,
            getDocState: async () => initialState,
            getModel: (rel) => (rel === 'bg.sl' && mounted ? bgModel : null),
            isActiveModel: () => false,
            isConnected: () => true,
            onModelSynced: vi.fn(),
            onRemoteContent,
            openFile: async () => ({
                content: 'aaa\nbbb\n',
                savedContent: 'aaa\nbbb\n',
                state: initialState,
            }),
            sendUpdate: vi.fn(),
        });

        // Background tab hydrates even when Monaco model is not yet mounted.
        binding.syncOpenFiles(new Set(['bg.sl']));
        await flushMicrotasks();
        expect(onRemoteContent).toHaveBeenCalledWith('bg.sl', 'aaa\nbbb\n');

        // Encode RelativePosition pointing at "bbb" (offset 4).
        const relBytes = binding.encodeRelPos('bg.sl', 4);
        expect(relBytes).toBeDefined();

        // Mount CRLF model and apply a remote insertion of "prefix\n" at offset 0.
        mounted = true;
        let remoteUpdate!: Uint8Array;
        hostDoc.on('update', (u) => {
            remoteUpdate = u;
        });
        hostDoc.getText('content').insert(0, 'prefix\n');
        binding.applyRemoteUpdate('bg.sl', remoteUpdate);

        expect(bgModel.getEOL()).toBe('\n');
        expect(bgModel.getValue()).toBe('prefix\naaa\nbbb\n');
        // RelativePosition shifted forward by "prefix\n".length (7) -> offset 11!
        expect(binding.resolveRelPos('bg.sl', relBytes)).toBe(11);

        // Closing the tab disposes the doc, notifies Main, and ignores stray updates.
        binding.syncOpenFiles(new Set());
        expect(closeFile).toHaveBeenCalledWith('bg.sl');
        expect(binding.hasDoc('bg.sl')).toBe(false);
        binding.applyRemoteUpdate('bg.sl', remoteUpdate);
        expect(binding.hasDoc('bg.sl')).toBe(false);
    });

    it('renames tracked docs in place preserving Y.UndoManager, fires onDocChanged after local edits, and does not mark failed hydrations as hydrated', async () => {
        const hostDoc = new Y.Doc();
        hostDoc.getText('content').insert(0, 'hello world');
        const initialState = Y.encodeStateAsUpdate(hostDoc);

        const model = new FakeTextModel('hello world');
        const closeFile = vi.fn();
        const sentPaths: string[] = [];
        const resolvedAfterChange: Array<number | null> = [];
        let relPosAnchor: number[] | undefined;

        let failNextOpen = true;
        let currentRel = 'a.sl';
        const binding = new YjsModelBinding({
            closeFile,
            eolLf: 0,
            getDocState: async (rel) =>
                rel === 'fail.sl' ? null : initialState,
            getModel: (rel) => (rel === currentRel ? model : null),
            isActiveModel: (m) => m === model,
            isConnected: () => true,
            onDocChanged: (rel) => {
                if (relPosAnchor) {
                    resolvedAfterChange.push(
                        binding.resolveRelPos(rel, relPosAnchor),
                    );
                }
            },
            onModelSynced: vi.fn(),
            onRemoteContent: vi.fn(),
            openFile: async (rel) => {
                if (rel === 'fail.sl' && failNextOpen) {
                    failNextOpen = false;
                    throw new Error('transient network error');
                }
                return {
                    content: 'hello world',
                    savedContent: 'hello world',
                    state: initialState,
                };
            },
            sendUpdate: (rel) => {
                sentPaths.push(rel);
            },
        });

        binding.attachModel('a.sl', model);
        await flushMicrotasks();

        // Anchor at "world" (offset 6); local insert of "big " at 0 shifts anchor to 10 by the time onDocChanged fires.
        relPosAnchor = binding.encodeRelPos('a.sl', 6);
        const change = model.userEdit(0, 0, 'big ');
        binding.applyLocalChanges('a.sl', [change]);
        expect(resolvedAfterChange.at(-1)).toBe(10);
        expect(sentPaths.at(-1)).toBe('a.sl');

        // In-place rename preserves Y.Doc & Y.UndoManager and routes subsequent updates to the new path.
        binding.rename('a.sl', 'b.sl');
        currentRel = 'b.sl';
        expect(binding.hasDoc('a.sl')).toBe(false);
        expect(binding.hasDoc('b.sl')).toBe(true);
        expect(closeFile).not.toHaveBeenCalled();

        expect(binding.undo('b.sl')).toBe(true);
        expect(model.getValue()).toBe('hello world');
        expect(sentPaths.at(-1)).toBe('b.sl');

        // Failed hydration stays unhydrated instead of corrupting an empty doc, and retries cleanly on next ensureDoc.
        binding.ensureDoc('fail.sl');
        await flushMicrotasks();
        expect(binding.getText('fail.sl')).toBeNull();

        binding.ensureDoc('fail.sl');
        await flushMicrotasks();
        expect(binding.getText('fail.sl')).toBe('hello world');
    });

    it('commits local slider previews synchronously into Y.Doc with native undo support', async () => {
        const hostDoc = new Y.Doc();
        hostDoc
            .getText('content')
            .insert(0, "bass: $saw('c2').lpf($slider('cut', 0.5, 0, 1))");
        const initialState = Y.encodeStateAsUpdate(hostDoc);

        const model = new FakeTextModel(
            "bass: $saw('c2').lpf($slider('cut', 0.5, 0, 1))",
        );
        const sentUpdates: Uint8Array[] = [];

        const binding = new YjsModelBinding({
            closeFile: vi.fn(),
            eolLf: 0,
            getDocState: async () => initialState,
            getModel: (rel) => (rel === 'main.sl' ? model : null),
            isActiveModel: (m) => m === model,
            isConnected: () => true,
            onModelSynced: vi.fn(),
            onRemoteContent: vi.fn(),
            openFile: async () => ({
                content: model.getValue(),
                savedContent: model.getValue(),
                state: initialState,
            }),
            sendUpdate: (_rel, u) => {
                sentUpdates.push(u);
                Y.applyUpdate(hostDoc, u);
            },
        });

        binding.attachModel('main.sl', model);
        await flushMicrotasks();

        // Simulate local preview mutation during drag (without calling applyLocalChanges)
        const idx = model.getValue().indexOf('0.5');
        model.userEdit(idx, 3, '0.73');
        expect(sentUpdates).toHaveLength(0);
        expect(hostDoc.getText('content').toJSON()).toContain('0.5');

        // On pointer-up, syncLocalPreviewToYjs commits synchronously into Y.Doc
        expect(binding.syncLocalPreviewToYjs('main.sl')).toBe(true);
        expect(sentUpdates).toHaveLength(1);
        expect(hostDoc.getText('content').toJSON()).toBe(
            "bass: $saw('c2').lpf($slider('cut', 0.73, 0, 1))",
        );

        // Immediately typing after release uses exact synced offsets (zero corruption)
        const endIdx = model.getValue().length;
        const tailEdit = model.userEdit(endIdx, 0, '.reverb(2)');
        binding.applyLocalChanges('main.sl', [tailEdit]);
        expect(hostDoc.getText('content').toJSON()).toBe(
            "bass: $saw('c2').lpf($slider('cut', 0.73, 0, 1)).reverb(2)",
        );

        // Cmd+Z undoes the tail edit first, then undoes the slider drag cleanly!
        expect(binding.undo('main.sl')).toBe(true);
        expect(model.getValue()).toBe(
            "bass: $saw('c2').lpf($slider('cut', 0.73, 0, 1))",
        );
        expect(binding.undo('main.sl')).toBe(true);
        expect(model.getValue()).toBe(
            "bass: $saw('c2').lpf($slider('cut', 0.5, 0, 1))",
        );
    });

    it('never merges a slider drag into prior typing and creates zero intermediary undo entries', async () => {
        const hostDoc = new Y.Doc();
        hostDoc
            .getText('content')
            .insert(0, "bass: $saw('c2').lpf($slider('cut', 0.5, 0, 1))");
        const initialState = Y.encodeStateAsUpdate(hostDoc);

        const model = new FakeTextModel(
            "bass: $saw('c2').lpf($slider('cut', 0.5, 0, 1))",
        );
        const sentUpdates: Uint8Array[] = [];

        const binding = new YjsModelBinding({
            closeFile: vi.fn(),
            eolLf: 0,
            getDocState: async () => initialState,
            getModel: (rel) => (rel === 'main.sl' ? model : null),
            isActiveModel: (m) => m === model,
            isConnected: () => true,
            onModelSynced: vi.fn(),
            onRemoteContent: vi.fn(),
            openFile: async () => ({
                content: model.getValue(),
                savedContent: model.getValue(),
                state: initialState,
            }),
            sendUpdate: (_rel, u) => {
                sentUpdates.push(u);
                Y.applyUpdate(hostDoc, u);
            },
        });

        binding.attachModel('main.sl', model);
        await flushMicrotasks();

        // User types a comment immediately before dragging a slider (within 500ms capture window)
        const commentEdit = model.userEdit(
            model.getValue().length,
            0,
            ' // lead',
        );
        binding.applyLocalChanges('main.sl', [commentEdit]);
        expect(sentUpdates).toHaveLength(1);

        // Multiple intermediary preview steps during drag never hit Y.Doc or Y.UndoManager
        for (const v of ['0.6', '0.7', '0.8', '0.9']) {
            const cur = model.getValue();
            const match = cur.match(/0\.\d+/);
            model.userEdit(match!.index!, match![0].length, v);
        }
        expect(sentUpdates).toHaveLength(1);

        // Commit on mouse-up sends ONE atomic Yjs update (0.5 -> 0.9)
        expect(binding.syncLocalPreviewToYjs('main.sl')).toBe(true);
        expect(sentUpdates).toHaveLength(2);
        expect(model.getValue()).toBe(
            "bass: $saw('c2').lpf($slider('cut', 0.9, 0, 1)) // lead",
        );

        // 1st Cmd+Z reverts ONLY the slider drag (0.9 -> 0.5) in ONE step (no 0.8/0.7/0.6!)
        expect(binding.undo('main.sl')).toBe(true);
        expect(model.getValue()).toBe(
            "bass: $saw('c2').lpf($slider('cut', 0.5, 0, 1)) // lead",
        );

        // 2nd Cmd+Z reverts the preceding typing separately
        expect(binding.undo('main.sl')).toBe(true);
        expect(model.getValue()).toBe(
            "bass: $saw('c2').lpf($slider('cut', 0.5, 0, 1))",
        );

        // Dragging away and back to the exact starting value creates ZERO undo steps
        const idx = model.getValue().indexOf('0.5');
        model.userEdit(idx, 3, '0.8');
        model.userEdit(idx, 3, '0.5');
        expect(binding.syncLocalPreviewToYjs('main.sl')).toBe(true);
        expect(binding.undo('main.sl')).toBe(false);
    });

    it('applyCodePreviewEdits live-updates Monaco with zero Y.Doc/UndoManager writes and safely maps concurrent local typing', async () => {
        const initial =
            "bass: $saw('c2').lpf($slider('cut', 100, 0, 1000))\nlead: $sine('e4')";
        const hostDoc = new Y.Doc();
        hostDoc.getText('content').insert(0, initial);
        const initialState = Y.encodeStateAsUpdate(hostDoc);

        const model = new FakeTextModel(initial);
        const sentUpdates: Uint8Array[] = [];
        const previewContents: string[] = [];
        const remoteContents: string[] = [];

        const binding = new YjsModelBinding({
            closeFile: vi.fn(),
            eolLf: 0,
            getDocState: async () => initialState,
            getModel: (rel) => (rel === 'main.sl' ? model : null),
            isActiveModel: (m) => m === model,
            isConnected: () => true,
            onModelSynced: vi.fn(),
            onPreviewContent: (_rel, text) => previewContents.push(text),
            onRemoteContent: (_rel, text) => remoteContents.push(text),
            openFile: async () => ({
                content: initial,
                savedContent: initial,
                state: initialState,
            }),
            sendUpdate: (_rel, u) => {
                sentUpdates.push(u);
                Y.applyUpdate(hostDoc, u);
            },
        });

        binding.attachModel('main.sl', model);
        await flushMicrotasks();
        remoteContents.length = 0;

        // Remote peer streams a growing slider preview (100 -> 1234, length +1).
        const start100 = model.getValue().indexOf('100');
        expect(
            binding.applyCodePreviewEdits('main.sl', [
                { end: start100 + 3, start: start100, text: '1234' },
            ]),
        ).toBe(true);
        expect(binding.hasPreview('main.sl')).toBe(true);
        expect(model.getValue()).toContain("('cut', 1234,");
        expect(binding.getModelText('main.sl')).toContain("('cut', 1234,");
        expect(sentUpdates).toHaveLength(0);
        expect(binding.undo('main.sl')).toBe(false);
        expect(previewContents).toHaveLength(1);
        expect(remoteContents).toHaveLength(0);

        // Local user types AFTER the previewed span (on the lead line): offset maps back accurately!
        const endOfModel = model.getValue().length;
        const tailChange = model.userEdit(endOfModel, 0, '.reverb(2)');
        binding.applyLocalChanges('main.sl', [tailChange]);
        expect(sentUpdates).toHaveLength(1);
        // Host Y.Doc received the local edit at the exact right offset WITHOUT leaking the remote preview!
        expect(hostDoc.getText('content').toJSON()).toBe(
            "bass: $saw('c2').lpf($slider('cut', 100, 0, 1000))\nlead: $sine('e4').reverb(2)",
        );

        // Local user types BEFORE the previewed span: previewSpan shifts cleanly too!
        const headChange = model.userEdit(0, 0, '// top\n');
        binding.applyLocalChanges('main.sl', [headChange]);
        expect(hostDoc.getText('content').toJSON()).toBe(
            "// top\nbass: $saw('c2').lpf($slider('cut', 100, 0, 1000))\nlead: $sine('e4').reverb(2)",
        );

        // Cancelling/resyncing reconciles Monaco back to authoritative Y.Doc text (keeping local typing).
        binding.resyncModel('main.sl');
        expect(binding.hasPreview('main.sl')).toBe(false);
        expect(model.getValue()).toBe(hostDoc.getText('content').toJSON());

        // Local drag using applyCodePreviewEdits commits as ONE atomic undo step on mouse-up.
        for (const val of ['250', '500', '775']) {
            const cur = binding.getModelText('main.sl')!;
            const m = cur.match(/\$slider\('cut', (\d+),/);
            const numStart = m!.index! + "$slider('cut', ".length;
            expect(
                binding.applyCodePreviewEdits('main.sl', [
                    {
                        end: numStart + m![1].length,
                        start: numStart,
                        text: val,
                    },
                ]),
            ).toBe(true);
        }
        const updatesBeforeCommit = sentUpdates.length;
        expect(binding.syncLocalPreviewToYjs('main.sl')).toBe(true);
        expect(sentUpdates).toHaveLength(updatesBeforeCommit + 1);
        expect(binding.hasPreview('main.sl')).toBe(false);
        expect(hostDoc.getText('content').toJSON()).toContain(
            "$slider('cut', 775,",
        );

        // Single undo reverts 775 -> 100 (skipping 250 and 500) without touching local typing!
        expect(binding.undo('main.sl')).toBe(true);
        expect(model.getValue()).toBe(
            "// top\nbass: $saw('c2').lpf($slider('cut', 100, 0, 1000))\nlead: $sine('e4').reverb(2)",
        );
    });

    it('keeps a keystroke typed inside a live preview relative to the previewed text', async () => {
        const initial = 'gain(0.5)';
        const hostDoc = new Y.Doc();
        hostDoc.getText('content').insert(0, initial);
        const initialState = Y.encodeStateAsUpdate(hostDoc);
        const model = new FakeTextModel(initial);
        const binding = new YjsModelBinding({
            closeFile: vi.fn(),
            eolLf: 0,
            getDocState: async () => initialState,
            getModel: (rel) => (rel === 'main.sl' ? model : null),
            isActiveModel: (m) => m === model,
            isConnected: () => true,
            onModelSynced: vi.fn(),
            onRemoteContent: vi.fn(),
            openFile: async () => ({
                content: initial,
                savedContent: initial,
                state: initialState,
            }),
            sendUpdate: (_rel, u) => {
                Y.applyUpdate(hostDoc, u);
            },
        });
        binding.attachModel('main.sl', model);
        await flushMicrotasks();

        // A remote drag previews 0.5 -> 0.83; the user types '1' between 8 and 3.
        binding.applyCodePreviewEdits('main.sl', [
            { end: 8, start: 5, text: '0.83' },
        ]);
        binding.applyLocalChanges('main.sl', [model.userEdit(8, 0, '1')]);
        expect(model.getValue()).toBe('gain(0.813)');
        expect(hostDoc.getText('content').toJSON()).toBe('gain(0.813)');
        expect(binding.hasPreview('main.sl')).toBe(false);
    });
});
