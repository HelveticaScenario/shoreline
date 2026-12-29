import { describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import {
    bindingOver,
    FakeTextModel,
    flushMicrotasks,
    inSession,
} from './bindingHarness';

describe('YjsModelBinding', () => {
    it("undoes and redoes only the local user's edits, never a peer's", async () => {
        const { binding, model, peerEdit, type } =
            await inSession('line1\nline2\n');
        type(0, 'LOCAL ');
        peerEdit((text) => text.insert(text.length - 1, ' REMOTE'));
        expect(model.getValue()).toBe('LOCAL line1\nline2 REMOTE\n');

        expect(binding.undo('main.sl')).toBe(true);
        expect(model.getValue()).toBe('line1\nline2 REMOTE\n');
        expect(binding.redo('main.sl')).toBe(true);
        expect(model.getValue()).toBe('LOCAL line1\nline2 REMOTE\n');
    });

    it('normalizes CRLF models, hydrates background tabs and prunes closed docs', async () => {
        const hostDoc = new Y.Doc();
        hostDoc.getText('content').insert(0, 'aaa\nbbb\n');
        const initialState = Y.encodeStateAsUpdate(hostDoc);
        const models: Record<string, FakeTextModel> = {};
        const closeFile = vi.fn();
        const onRemoteContent = vi.fn();
        const binding = bindingOver(models, {
            closeFile,
            getDocState: async () => initialState,
            isConnected: () => true,
            onRemoteContent,
        });

        // A background tab hydrates before its Monaco model exists.
        binding.syncOpenFiles(new Set(['bg.sl']));
        await flushMicrotasks();
        expect(onRemoteContent).toHaveBeenCalledWith('bg.sl', 'aaa\nbbb\n');
        const anchor = binding.encodeRelPos('bg.sl', 4);

        const model = new FakeTextModel('aaa\r\nbbb\r\n', '\r\n');
        models['bg.sl'] = model;
        let remoteUpdate!: Uint8Array;
        hostDoc.on('update', (u) => {
            remoteUpdate = u;
        });
        hostDoc.getText('content').insert(0, 'prefix\n');
        binding.applyRemoteUpdate('bg.sl', remoteUpdate);
        expect(model.getEOL()).toBe('\n');
        expect(model.getValue()).toBe('prefix\naaa\nbbb\n');
        expect(binding.resolveRelPos('bg.sl', anchor)).toBe(11);

        // Closing the tab drops the doc, tells Main, and ignores stray updates.
        binding.syncOpenFiles(new Set());
        expect(closeFile).toHaveBeenCalledWith('bg.sl');
        binding.applyRemoteUpdate('bg.sl', remoteUpdate);
        expect(binding.getText('bg.sl')).toBeNull();
    });

    it('keeps the undo history of a renamed doc and sends its updates under the new path', async () => {
        const model = new FakeTextModel('hello world');
        const models: Record<string, FakeTextModel> = { 'a.sl': model };
        const hostDoc = new Y.Doc();
        hostDoc.getText('content').insert(0, 'hello world');
        const closeFile = vi.fn();
        const sentPaths: string[] = [];
        let anchor: number[] | undefined;
        const resolved: Array<number | null> = [];
        const binding = bindingOver(models, {
            closeFile,
            getDocState: async () => Y.encodeStateAsUpdate(hostDoc),
            isConnected: () => true,
            onDocChanged: (id) => {
                resolved.push(binding.resolveRelPos(id, anchor));
            },
            sendUpdate: (id) => sentPaths.push(id),
        });
        binding.attachModel('a.sl', model);
        await flushMicrotasks();

        // An anchor at "world" has moved by the time listeners hear of the edit.
        anchor = binding.encodeRelPos('a.sl', 6);
        binding.applyLocalChanges('a.sl', [model.userEdit(0, 0, 'big ')]);
        expect(resolved.at(-1)).toBe(10);
        expect(sentPaths.at(-1)).toBe('a.sl');

        binding.rename('a.sl', 'b.sl');
        models['b.sl'] = model;
        delete models['a.sl'];
        expect(binding.getText('a.sl')).toBeNull();
        expect(closeFile).not.toHaveBeenCalled();
        expect(binding.undo('b.sl')).toBe(true);
        expect(model.getValue()).toBe('hello world');
        expect(sentPaths.at(-1)).toBe('b.sl');
    });

    it('reports edits to a buffer the editor does not show', () => {
        const onRemoteContent = vi.fn();
        const shown = new FakeTextModel('shown');
        const hidden = new FakeTextModel('hidden');
        const binding = bindingOver(
            { 'hidden.sl': hidden, 'shown.sl': shown },
            { isActiveModel: (model) => model === shown, onRemoteContent },
        );
        for (const [id, model] of [
            ['shown.sl', shown],
            ['hidden.sl', hidden],
        ] as const) {
            binding.attachModel(id, model);
            binding.applyLocalChanges(id, [model.userEdit(0, 0, 'un')]);
        }
        expect(onRemoteContent.mock.calls).toEqual([['hidden.sl', 'unhidden']]);
    });
});

const SLIDER = "bass: $saw('c2').lpf($slider('cut', 100, 0, 1000))";

describe("edits made before the session's text arrives", () => {
    const LOCAL = 'a: $saw(1)\nb: $sine(2)\n';
    /** `LOCAL` open while the session's `shared` is on its way, until `arrive`. */
    async function opening(shared: string) {
        const { promise, resolve } = Promise.withResolvers<void>();
        return {
            ...(await inSession(LOCAL, { once: promise, shared })),
            arrive: async () => {
                resolve();
                await flushMicrotasks();
            },
        };
    }

    it.each([
        ['the same', LOCAL, LOCAL.replace('1', '74')],
        [
            'longer above and below them',
            `// top\n${LOCAL}c: $tri(3)\n`,
            `// top\n${LOCAL.replace('1', '74')}c: $tri(3)\n`,
        ],
        [
            'different on their line',
            LOCAL.replace('$saw', '$square'),
            LOCAL.replace('$saw(1', '$square(74'),
        ],
        ['without their line', 'b: $sine(2)\n', '74b: $sine(2)\n'],
    ])('stay when it is %s', async (_case, shared, merged) => {
        const { arrive, binding, hostText, model, type } =
            await opening(shared);
        type(9, '3');
        type(10, '4');
        type(8, '7', 2);
        await arrive();
        expect(model.getValue()).toBe(merged);
        expect(hostText()).toBe(merged);
        binding.undo('main.sl');
        expect(model.getValue()).toBe(shared);
    });

    it('leave the caret in the line being typed', async () => {
        const { arrive, model, type } = await opening(`// top\n${LOCAL}`);
        type(9, '3');
        const applyEdits = vi.spyOn(model, 'applyEdits');
        await arrive();
        expect(applyEdits.mock.calls.flat(2)).toEqual([
            {
                forceMoveMarkers: false,
                range: {
                    endColumn: 1,
                    endLineNumber: 1,
                    startColumn: 1,
                    startLineNumber: 1,
                },
                text: '// top\n',
            },
        ]);
    });

    it("are sent as what made them, a control's or typing", async () => {
        const { arrive, binding, kinds, model, type } = await opening(LOCAL);
        binding.runInGesture('main.sl', false, () => type(9, '3'));
        type(10, '4');
        await arrive();
        expect(kinds).toEqual(['control', 'typing']);
        binding.undo('main.sl');
        expect(model.getValue()).toBe(LOCAL.replace('1', '13'));
    });
});

describe('formatting', () => {
    /** Formatting puts a space after the label. */
    const SPACE = [{ rangeLength: 0, rangeOffset: 2, text: ' ' }];

    it('is an undo step of its own, whose undo is formatting too', async () => {
        const { binding, hostText, kinds, type } = await inSession('a:$saw(1)');
        type(7, '2');
        binding.applyLocalChanges('main.sl', SPACE, true);
        type(8, '3');
        expect(hostText()).toBe('a: $saw(321)');
        binding.undo('main.sl');
        expect(hostText()).toBe('a: $saw(21)');
        binding.undo('main.sl');
        expect(hostText()).toBe('a:$saw(21)');
        binding.undo('main.sl');
        expect(hostText()).toBe('a:$saw(1)');
        expect(kinds).toEqual([
            'typing',
            'format',
            'typing',
            'undo',
            'format',
            'undo',
        ]);
    });

    it('of typing is told apart from redoing it', async () => {
        const { binding, hostText, kinds, type } =
            await inSession('a: $saw(1)');
        type(8, '2');
        for (const step of ['undo', 'redo', 'undo'] as const) {
            binding[step]('main.sl');
        }
        expect(hostText()).toBe('a: $saw(1)');
        expect(kinds).toEqual(['typing', 'undo', 'redo', 'undo']);
    });

    it('of what a control wrote is undone with it', async () => {
        const { binding, hostText, kinds, type } = await inSession('a:$saw(1)');
        binding.runInGesture('main.sl', false, () => type(7, '2', 1));
        binding.formatInGesture('main.sl', () => {
            binding.applyLocalChanges('main.sl', SPACE);
        });
        expect(hostText()).toBe('a: $saw(2)');
        binding.undo('main.sl');
        expect(hostText()).toBe('a:$saw(1)');
        binding.redo('main.sl');
        expect(hostText()).toBe('a: $saw(2)');
        // The undo and the redo take code out and put it back.
        expect(kinds).toEqual(['control', 'format', 'control', 'control']);
    });
});

describe('live previews', () => {
    it('stay out of the doc until released, then land as one undo step apart from typing', async () => {
        const onRemoteContent = vi.fn();
        const { binding, hostText, model, preview, sent, type } =
            await inSession(SLIDER, { onRemoteContent });
        type(SLIDER.length, ' // lead');
        expect(sent).toHaveLength(1);

        for (const [was, next] of [
            ['100,', '250,'],
            ['250,', '500,'],
            ['500,', '775,'],
        ]) {
            expect(preview(was, next)).toBe(true);
        }
        expect(sent).toHaveLength(1);
        expect(onRemoteContent).toHaveBeenLastCalledWith(
            'main.sl',
            model.getValue(),
        );

        expect(binding.syncLocalPreviewToYjs('main.sl')).toBe(true);
        expect(sent).toHaveLength(2);
        const landed = `${SLIDER.replace('100', '775')} // lead`;
        expect(hostText()).toBe(landed);
        type(landed.length, '!');

        binding.undo('main.sl');
        expect(model.getValue()).toBe(landed);
        binding.undo('main.sl');
        expect(model.getValue()).toBe(`${SLIDER} // lead`);
        binding.undo('main.sl');
        expect(model.getValue()).toBe(SLIDER);
    });

    it('leave no undo step when the drag ends where it began', async () => {
        const { binding, preview, sent } = await inSession(SLIDER);
        preview('100', '800');
        preview('800', '100');
        expect(binding.syncLocalPreviewToYjs('main.sl')).toBe(true);
        expect(sent).toHaveLength(0);
        expect(binding.undo('main.sl')).toBe(false);
    });

    it('take typing beside them at the place it was typed', async () => {
        const { binding, hostText, model, preview, type } =
            await inSession(SLIDER);
        preview('100', '1234', 'slider:cut');
        type(model.getValue().length, '.reverb(2)');
        type(0, '// top\n');
        expect(hostText()).toBe(`// top\n${SLIDER}.reverb(2)`);
        binding.revertPreview('main.sl', 'slider:cut');
        expect(model.getValue()).toBe(hostText());
    });

    it('of two peers stay uncommitted when the user types between them', async () => {
        const { binding, hostText, model, preview, type } =
            await inSession('a: 1\nmid\nb: 2');
        preview('1', '9', 'slider:a');
        preview('2', '8', 'slider:b');
        type(5, 'X');
        expect(model.getValue()).toBe('a: 9\nXmid\nb: 8');
        expect(hostText()).toBe('a: 1\nXmid\nb: 2');
        binding.revertPreview('main.sl', 'slider:b');
        expect(model.getValue()).toBe('a: 9\nXmid\nb: 2');
        binding.revertPreview('main.sl', 'slider:a');
        expect(model.getValue()).toBe(hostText());
    });

    it('land with a keystroke typed inside them', async () => {
        const { hostText, kinds, model, preview, type } =
            await inSession('gain(0.5)');
        preview('0.5', '0.83', 'slider:gain');
        type(8, '1');
        expect(model.getValue()).toBe('gain(0.813)');
        expect(hostText()).toBe('gain(0.813)');
        expect(kinds).toEqual(['control', 'typing']);
    });

    it("give way to the peer's commit of a value they never showed", async () => {
        const { hostText, model, peerEdit, preview } =
            await inSession('gain(0.5)');
        preview('0.5', '0.55', 'slider:gain');
        // The commit inserts only the digit that differs.
        peerEdit((text) => text.insert(7, '6'));
        expect(hostText()).toBe('gain(0.65)');
        expect(model.getValue()).toBe('gain(0.65)');
    });

    it('survive a switch to another tab and back', async () => {
        const { binding, model, preview } = await inSession('gain(0.5)');
        preview('0.5', '0.83', 'slider:gain');
        binding.attachModel('main.sl', model);
        expect(model.getValue()).toBe('gain(0.83)');
    });

    it('never split an emoji, whether landing or taking a peer edit', async () => {
        const { binding, hostText, peerEdit, preview } =
            await inSession("a('\u{1F600}', 1)");
        preview('\u{1F600}', '\u{1F601}');
        peerEdit((text) => {
            text.delete(8, 1);
            text.insert(8, '2');
        });
        binding.syncLocalPreviewToYjs('main.sl');
        expect(hostText()).toBe("a('\u{1F601}', 2)");
    });
});
