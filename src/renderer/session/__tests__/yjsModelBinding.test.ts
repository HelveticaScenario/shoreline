import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import {
    bindingOver,
    FakeTextModel,
    flushMicrotasks,
    inSession,
} from './bindingHarness';
import { panelPreviewOwner } from '../yjsPreviewRegions';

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

describe('live previews', () => {
    afterEach(() => {
        vi.useRealTimers();
    });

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
        vi.useFakeTimers();
        const { binding, hostText, model, preview, type } =
            await inSession(SLIDER);
        preview('100', '1234', 'slider:cut');
        type(model.getValue().length, '.reverb(2)');
        type(0, '// top\n');
        expect(hostText()).toBe(`// top\n${SLIDER}.reverb(2)`);
        binding.settlePreview('main.sl', 'slider:cut');
        vi.runAllTimers();
        expect(model.getValue()).toBe(hostText());
    });

    it('of two peers stay uncommitted when the user types between them', async () => {
        vi.useFakeTimers();
        const { binding, hostText, model, preview, type } =
            await inSession('a: 1\nmid\nb: 2');
        preview('1', '9', 'slider:a');
        preview('2', '8', 'slider:b');
        type(5, 'X');
        expect(model.getValue()).toBe('a: 9\nXmid\nb: 8');
        expect(hostText()).toBe('a: 1\nXmid\nb: 2');
        binding.settlePreview('main.sl', 'slider:b');
        vi.runAllTimers();
        expect(model.getValue()).toBe('a: 9\nXmid\nb: 2');
        binding.settlePreview('main.sl', 'slider:a');
        vi.runAllTimers();
        expect(model.getValue()).toBe(hostText());
    });

    it('stay when their control previews again within the grace', async () => {
        vi.useFakeTimers();
        const { binding, model, preview } = await inSession('gain(0.5)');
        const owner = 'slider:gain';
        preview('0.5', '0.8', owner);
        binding.settlePreview('main.sl', owner);
        binding.settlePreview('main.sl', owner);
        preview('0.8', '0.9', owner);
        vi.runAllTimers();
        expect(model.getValue()).toBe('gain(0.9)');
        binding.settlePreview('main.sl', owner);
        // A value the model shows takes no edits.
        binding.applyCodePreviewEdits('main.sl', [], { owner });
        vi.runAllTimers();
        expect(model.getValue()).toBe('gain(0.9)');
    });

    it("of peers' panels go together, beside a control's that stays", async () => {
        vi.useFakeTimers();
        const { binding, model, preview } = await inSession('q: 1, x: 2');
        preview('q: 1', 'q: 3', panelPreviewOwner('eq', 0));
        preview(', x', ', w: 9, x', panelPreviewOwner('eq', 1));
        preview('2', '5', 'slider:x');
        binding.settlePanelPreviews();
        vi.runAllTimers();
        expect(model.getValue()).toBe('q: 1, x: 5');
    });

    it('land with a keystroke typed inside them', async () => {
        const { hostText, model, preview, type } = await inSession('gain(0.5)');
        preview('0.5', '0.83', 'slider:gain');
        type(8, '1');
        expect(model.getValue()).toBe('gain(0.813)');
        expect(hostText()).toBe('gain(0.813)');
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
