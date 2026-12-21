import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { bindingOver, FakeTextModel, flushMicrotasks } from './bindingHarness';

/**
 * `song.sl` in a `set` folder, bound to a session that drops updates for paths
 * it does not have, as the main process does.
 */
async function boundSong() {
    const sessionDoc = new Y.Doc();
    sessionDoc.getText('content').insert(0, 'hello');
    const state = Y.encodeStateAsUpdate(sessionDoc);
    const model = new FakeTextModel('hello');
    let sessionPath = 'set/song.sl';
    const binding = bindingOver(
        { 'live/song.sl': model, 'set/song.sl': model },
        {
            getDocState: async () => state,
            isConnected: () => true,
            sendUpdate: (path, update) => {
                if (path === sessionPath) {
                    Y.applyUpdate(sessionDoc, update);
                }
            },
        },
    );
    binding.attachModel('set/song.sl', model);
    await flushMicrotasks();
    return {
        binding,
        renameInSession: (path: string) => {
            sessionPath = path;
        },
        sessionText: () => sessionDoc.getText('content').toJSON(),
        type: (path: string, at: number, text: string) =>
            binding.applyLocalChanges(path, [model.userEdit(at, 0, text)]),
    };
}

describe('a buffer renamed while someone types in it', () => {
    it.each([
        ['its file', 'set/song.sl', 'live/song.sl'],
        ['its folder', 'set', 'live'],
    ])(
        'keeps syncing after a rename of %s',
        async (_what, oldPath, newPath) => {
            const { binding, renameInSession, sessionText, type } =
                await boundSong();
            renameInSession('live/song.sl');
            // The editor has not heard of the rename yet.
            type('set/song.sl', 5, ' there');
            expect(sessionText()).toBe('hello');

            binding.rename(oldPath, newPath);
            expect(sessionText()).toBe('hello there');
            type('live/song.sl', 11, '!');
            expect(sessionText()).toBe('hello there!');
        },
    );
});
