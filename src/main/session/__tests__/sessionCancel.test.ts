/** Cancelling a queued update, between a real host and guest. */
import { expect, it, vi } from 'vitest';
import { withSessionWorkspace } from './sessionMembers';
import {
    editText,
    session,
    SONG,
    typeAtStart,
    type Member,
} from './songSession';

vi.mock('hyperswarm', async () => ({
    default: (await import('../../../renderer/session/__tests__/inMemorySwarm'))
        .InMemorySwarm,
}));
vi.mock('../localNetworkPermission', () => ({ askForLocalNetwork: () => {} }));

withSessionWorkspace({ 'kick.wav': 'RIFF', 'song.sl': SONG });

/** A session playing `song.sl`, which its guest has open. */
async function playing() {
    const { guest, host } = await session();
    await guest.manager.openFile('song.sl');
    await host.manager.requestPlaybackRun('song.sl', 'Immediate');
    await vi.waitFor(() => expect(guest.onPlaybackCommand).toHaveBeenCalled());
    return { guest, host };
}

const lastCommand = ({ onPlaybackCommand }: Member) =>
    onPlaybackCommand.mock.lastCall?.[0];

/** `by` types `text` first in the song and queues an update once all have it. */
async function queue(by: Member, all: Member[], text: string) {
    typeAtStart(by.manager, 'song.sl', text);
    for (const { manager } of all) {
        await vi.waitFor(() =>
            expect(manager.getDocContent('song.sl')).toContain(text),
        );
    }
    await by.manager.requestPlaybackRun('song.sl', 'NextBar');
}

it.each(['guest', 'host'] as const)(
    'the %s takes their update back for everyone',
    async (who) => {
        const both = await playing();
        await queue(both[who], [both.host, both.guest], "pad: $sine('e3')\n");
        expect(await both[who].manager.cancelQueuedRun()).toBe('cancelled');
        for (const peer of [both.host, both.guest]) {
            await vi.waitFor(() =>
                expect(lastCommand(peer)).toMatchObject({
                    kind: 'cancel',
                    playing: { bufferPath: 'song.sl', source: SONG },
                    senderId: both[who].manager.getSnapshot().selfId,
                }),
            );
        }
    },
);

it.each([
    ['guest', 'host', 'Host'],
    ['host', 'guest', 'Guest'],
] as const)(
    'the %s hears that theirs went with the %s’s',
    async (told, canceller, by) => {
        const both = await playing();
        const all = [both.host, both.guest];
        await queue(both[canceller], all, "const root = 'g3'\n");
        // A note that plays only with the name it uses.
        editText(both[told].manager, 'song.sl', (text) => {
            const at = text.toJSON().indexOf("'e4'");
            text.delete(at, 4);
            text.insert(at, 'root');
        });
        await vi.waitFor(() =>
            expect(both.host.manager.getDocContent('song.sl')).toContain(
                '(root)',
            ),
        );
        await both[told].manager.requestPlaybackRun('song.sl', 'NextBar');
        await both[canceller].manager.cancelQueuedRun();
        await vi.waitFor(() =>
            expect(both[told].onNotice).toHaveBeenCalledWith({
                by,
                kind: 'updateDropped',
            }),
        );
        expect(both[canceller].onNotice).not.toHaveBeenCalled();
    },
);

it('a guest fetches no samples for a run that has ended', async () => {
    const { guest } = await session();
    const source = "kick: $sampler('kick.wav', $`x`)\n";
    await expect(
        guest.manager.ensureAssetsForSource(source, AbortSignal.abort()),
    ).rejects.toThrow('cancelled');
});
