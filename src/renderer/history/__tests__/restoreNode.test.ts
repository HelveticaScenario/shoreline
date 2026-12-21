import { describe, expect, test, vi } from 'vitest';
import { realTextModel } from '../../app/__tests__/textModel';
import { setBufferGestureHook } from '../../session/sessionBufferHooks';
import { restoreNode } from '../restoreNode';

const FILE = '/ws/song.sl';
const PLAYING = "bass: $saw('c2')\n";
const NODE = "bass: $saw('c1')\npad: $sine('c4')\n";

/** A history whose node `n` is `NODE`; `during` runs while a restore is on its way. */
function history(during: () => void = () => {}) {
    return {
        restore: vi.fn(async (_file: string, id: string, _kept: string) => {
            during();
            return id === 'n' ? NODE : null;
        }),
        undoRestore: vi.fn(async (_file: string, _id: string) => {}),
    };
}

describe('restoreNode', () => {
    test('sends the buffer text for main to keep', async () => {
        const api = history();
        const { model } = realTextModel(PLAYING);
        await expect(
            restoreNode({ api, filePath: FILE, id: 'n', model }),
        ).resolves.toBe(true);
        expect(api.restore.mock.calls).toEqual([[FILE, 'n', PLAYING]]);
    });

    test('keeps text typed while the restore was on its way before replacing it', async () => {
        const { model, text, type } = realTextModel(PLAYING);
        let typed = false;
        const api = history(() => {
            if (!typed) {
                typed = true;
                type(0, '// typed\n');
            }
        });
        await restoreNode({
            api,
            filePath: FILE,
            id: 'n',
            model,
        });
        expect(api.restore.mock.calls.map((call) => call[2])).toEqual([
            PLAYING,
            `// typed\n${PLAYING}`,
        ]);
        expect(text()).toBe(NODE);
    });

    test("replaces the buffer with the node's text as one undo step", async () => {
        const { model, text, type, undo, redo } = realTextModel(PLAYING);
        type(0, '// edit\n');
        const edited = text();
        await restoreNode({
            api: history(),
            filePath: FILE,
            id: 'n',
            model,
        });
        expect(text()).toBe(NODE);
        undo();
        expect(text()).toBe(edited);
        redo();
        expect(text()).toBe(NODE);
    });

    test('takes the restore back when its step is undone, and restores again when it is redone', async () => {
        const api = history();
        const { model, redo, type, undo } = realTextModel(PLAYING);
        await restoreNode({ api, filePath: FILE, id: 'n', model });
        type(0, '// edit\n');
        expect(api.undoRestore).not.toHaveBeenCalled();
        undo();
        undo();
        expect(model.getValue()).toBe(PLAYING);
        expect(api.undoRestore.mock.calls).toEqual([[FILE, 'n']]);
        expect(api.restore).toHaveBeenCalledTimes(1);
        redo();
        expect(api.restore.mock.calls.slice(1)).toEqual([[FILE, 'n', NODE]]);
        undo();
        expect(api.undoRestore).toHaveBeenCalledTimes(2);
    });

    test("closes the buffer CRDT's undo step on both sides of the replacement", async () => {
        const { model, text, type } = realTextModel(PLAYING);
        const steps: string[] = [];
        setBufferGestureHook({
            land: () => {},
            preview: (_uri, _continuation, _edits, write) => write(),
            runInGesture: (_uri, _continuation, fn) => fn(),
            stopUndoCapturing: () => steps.push(`stop ${text()}`),
        });
        try {
            type(0, '// edit\n');
            await restoreNode({
                api: history(),
                filePath: FILE,
                id: 'n',
                model,
            });
        } finally {
            setBufferGestureHook(null);
        }
        expect(steps).toEqual([`stop // edit\n${PLAYING}`, `stop ${NODE}`]);
    });

    test('leaves the buffer alone when the history has no such node', async () => {
        const { model, text } = realTextModel(PLAYING);
        await expect(
            restoreNode({
                api: history(),
                filePath: FILE,
                id: 'gone',
                model,
            }),
        ).resolves.toBe(false);
        expect(text()).toBe(PLAYING);
    });
});
