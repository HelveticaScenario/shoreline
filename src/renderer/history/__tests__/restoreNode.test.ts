import { describe, expect, test, vi } from 'vitest';
import { realTextModel } from '../../app/__tests__/textModel';
import { setBufferGestureHook } from '../../session/sessionBufferHooks';
import { carryRestores, restoreNode } from '../restoreNode';

const FILE = '/ws/song.sl';
const PLAYING = "bass: $saw('c2')\n";
const NODE = "bass: $saw('c1')\npad: $sine('c4')\n";

/** A history whose update `n` is `NODE`; `during` runs while a restore is on its way. */
function history(during: () => void = () => {}) {
    return {
        restore: vi.fn(async (_file: string, id: string) => {
            during();
            return id === 'n' ? NODE : null;
        }),
        undoRestore: vi.fn(async (_file: string, _id: string) => {}),
    };
}

/** Restores an update of `FILE`, which stays wanted. */
const restore = (
    options: Omit<Parameters<typeof restoreNode>[0], 'filePath' | 'isWanted'>,
) => restoreNode({ filePath: FILE, isWanted: () => true, ...options });

describe('restoreNode', () => {
    test('brings back text typed while the restore was on its way with one undo', async () => {
        const { model, text, type, undo } = realTextModel(PLAYING);
        const api = history(() => type(0, '// typed\n'));
        await expect(restore({ api, id: 'n', model })).resolves.toBe(true);
        expect(api.restore.mock.calls).toEqual([[FILE, 'n']]);
        expect(text()).toBe(NODE);
        undo();
        expect(text()).toBe(`// typed\n${PLAYING}`);
        expect(api.undoRestore.mock.calls).toEqual([[FILE, 'n']]);
    });

    test("replaces the buffer with the update's text as one undo step", async () => {
        const { model, text, type, undo, redo } = realTextModel(PLAYING);
        type(0, '// edit\n');
        const edited = text();
        await restore({
            api: history(),
            id: 'n',
            model,
        });
        expect(text()).toBe(NODE);
        undo();
        expect(text()).toBe(edited);
        redo();
        expect(text()).toBe(NODE);
    });

    test('writes only what differs, so whoever holds the rest still does', async () => {
        const { model } = realTextModel(`${PLAYING}pad: $sine('e4')\n`);
        const written: Record<string, string> = {};
        const before = model.getValue();
        model.onDidChangeContent(({ changes }) => {
            for (const { rangeLength, rangeOffset, text } of changes) {
                const was = before.slice(rangeOffset).slice(0, rangeLength);
                written[was] = text;
            }
        });
        await restore({ api: history(), id: 'n', model });
        expect(written).toEqual({ c2: 'c1', e4: 'c4' });
    });

    test('takes the restore back when its step is undone, and restores again when it is redone', async () => {
        const api = history();
        const { model, redo, type, undo } = realTextModel(PLAYING);
        await restore({ api, id: 'n', model });
        type(0, '// edit\n');
        expect(api.undoRestore).not.toHaveBeenCalled();
        undo();
        undo();
        expect(model.getValue()).toBe(PLAYING);
        expect(api.undoRestore.mock.calls).toEqual([[FILE, 'n']]);
        expect(api.restore).toHaveBeenCalledTimes(1);
        redo();
        expect(api.restore.mock.calls.slice(1)).toEqual([[FILE, 'n']]);
        undo();
        expect(api.undoRestore).toHaveBeenCalledTimes(2);
    });

    test('follows each of two restores as they are undone and redone', async () => {
        const texts: Record<string, string> = { a: 'a: $sine(1)', b: NODE };
        const calls: string[] = [];
        const api = {
            restore: async (_file: string, id: string) => {
                calls.push(`restore ${id}`);
                return texts[id];
            },
            undoRestore: async (_file: string, id: string) => {
                calls.push(`undo ${id}`);
            },
        };
        const { model, redo, text, undo } = realTextModel(PLAYING);
        await restore({ api, id: 'a', model });
        await restore({ api, id: 'b', model });
        undo();
        undo();
        expect(text()).toBe(PLAYING);
        redo();
        redo();
        expect(text()).toBe(NODE);
        expect(calls).toEqual([
            'restore a',
            'restore b',
            'undo b',
            'undo a',
            'restore a',
            'restore b',
        ]);
    });

    test('takes the restore back under the new path once the buffer moved', async () => {
        const api = history();
        const { model } = realTextModel(PLAYING);
        await restore({ api, id: 'n', model });
        const moved = realTextModel(NODE);
        carryRestores(model, moved.model, '/w/moved.sl');
        moved.model.setValue(PLAYING);
        expect(api.undoRestore.mock.calls).toEqual([['/w/moved.sl', 'n']]);
        moved.model.setValue(NODE);
        expect(api.restore.mock.calls.slice(1)).toEqual([['/w/moved.sl', 'n']]);
        model.setValue(PLAYING);
        expect(api.undoRestore).toHaveBeenCalledTimes(1);
    });

    test('forgets an undone restore once another is made', async () => {
        const api = history();
        const { model, undo } = realTextModel(PLAYING);
        await restore({ api, id: 'n', model });
        undo();
        await restore({ api, id: 'n', model });
        undo();
        expect(model.getValue()).toBe(PLAYING);
        expect(api.undoRestore).toHaveBeenCalledTimes(2);
        expect(api.restore).toHaveBeenCalledTimes(2);
    });

    test("closes the buffer CRDT's undo step on both sides of the replacement", async () => {
        const { model, text, type } = realTextModel(PLAYING);
        const steps: string[] = [];
        setBufferGestureHook({
            land: () => {},
            preview: (_uri, _continuation, _edits, write) => write(),
            formatInGesture: (_uri, fn) => fn(),
            runHistory: () => {},
            stopUndoCapturing: () => steps.push(`stop ${text()}`),
        });
        try {
            type(0, '// edit\n');
            await restore({
                api: history(),
                id: 'n',
                model,
            });
        } finally {
            setBufferGestureHook(null);
        }
        expect(steps).toEqual([`stop // edit\n${PLAYING}`, `stop ${NODE}`]);
    });

    test('leaves the buffer alone when the history has no such update', async () => {
        const { model, text } = realTextModel(PLAYING);
        await expect(
            restore({
                api: history(),
                id: 'gone',
                model,
            }),
        ).resolves.toBe(false);
        expect(text()).toBe(PLAYING);
    });

    test('takes back a restore that is not wanted by the time it is answered', async () => {
        const { model, text } = realTextModel(PLAYING);
        const api = history();
        await expect(
            restoreNode({
                api,
                filePath: FILE,
                id: 'n',
                isWanted: () => false,
                model,
            }),
        ).resolves.toBe(false);
        expect(text()).toBe(PLAYING);
        expect(api.undoRestore.mock.calls).toEqual([[FILE, 'n']]);
    });
});
