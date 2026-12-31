/**
 * A cancel can find an update on its way: someone else's being queued again,
 * or one still being checked and fetched on every computer.
 */
import { describe, expect, it, vi } from 'vitest';
import {
    ADA,
    HOST,
    LANDS_IN_MS,
    lastCommand,
    LEAD_NOTE,
    lines,
    NOTE,
    onceWhileValidating,
    queue,
    SAM,
    settle,
    sim,
    SONG,
    switchBoth,
    switchTo,
    turnUp,
    withPlayingSong,
} from './cancelSim';

withPlayingSong();

describe("someone else's update being queued again", () => {
    /** Sam cancels an update that held Ada's too, whose guests never finish. */
    const requeueHeld = async () => {
        await queue(SAM, NOTE);
        await queue(ADA, LEAD_NOTE);
        sim.holdGuests(true);
        sim.cancel(SAM);
        await vi.waitFor(() => expect(sim.isPreparing()).toBe(true));
    };

    it('starts over when the file is renamed', async () => {
        await requeueHeld();
        sim.holdGuests(false);
        sim.rename('song.sl', 'verse.sl');
        await settle();
        expect(lastCommand()).toMatchObject({
            bufferPath: 'verse.sl',
            kind: 'run',
            senderId: ADA,
        });
        expect(sim.dropped).toEqual([]);
    });

    it('is dropped, and they are told, when the sync is cancelled', async () => {
        await requeueHeld();
        expect(sim.runner.cancelAssetSync(HOST)).toBe(true);
        await settle();
        expect(lastCommand().kind).toBe('cancel');
        expect(sim.isPreparing()).toBe(false);
        expect(sim.dropped).toEqual([{ cancelledBy: HOST, senderId: ADA }]);
    });

    it.each([
        ['their update', () => sim.cancel(ADA) === 'cancelled'],
        ['the sync', () => sim.runner.cancelAssetSync(ADA)],
    ])('is theirs to cancel too, by %s', async (_what, cancel) => {
        await requeueHeld();
        expect(cancel()).toBe(true);
        await settle();
        expect(lastCommand().kind).toBe('cancel');
        expect(sim.isPreparing()).toBe(false);
        expect(sim.dropped).toEqual([]);
    });

    it('goes with its file', async () => {
        await switchBoth();
        sim.cancel(SAM);
        sim.remove('b.sl');
        await settle();
        expect(lastCommand().kind).toBe('cancel');
        expect(sim.committedSource()).toBe(SONG);
        expect(sim.dropped).toEqual([{ cancelledBy: SAM, senderId: ADA }]);
    });

    it('keeps a fader moved while it is checked', async () => {
        await queue(SAM, NOTE);
        await queue(ADA, LEAD_NOTE);
        onceWhileValidating(() => turnUp('bass', 2));
        sim.cancel(SAM);
        await settle();
        expect(lines(sim.committedSource())).toEqual([
            "bass: $saw('c2').track({ gain: 2 })",
            "lead: $sine('a4').track({ gain: 4 })",
        ]);
    });

    it('is forgotten on Stop', async () => {
        await requeueHeld();
        sim.holdGuests(false);
        sim.stop(HOST);
        const sent = sim.commands.length;
        await sim.run(HOST);
        expect(sim.commands).toHaveLength(sent + 1);
        expect(lastCommand()).toMatchObject({ kind: 'run', senderId: HOST });
    });

    it('plays with an update committed before it', async () => {
        await queue(SAM, NOTE);
        await queue(ADA, LEAD_NOTE);
        sim.cancel(SAM);
        await sim.run(HOST);
        expect(sim.committedSource()).toContain('a4');
        expect(sim.committedSource()).toContain('c2');
    });

    describe('while the host prepares an update', () => {
        /** Sam cancels while the host's update waits for the guests. */
        const requeueBefore = async (path?: string, onCancel?: () => void) => {
            await queue(SAM, NOTE);
            await queue(ADA, LEAD_NOTE);
            sim.holdGuests(true);
            const ofHost = sim.ask(HOST, 'NextBar', [], path);
            await vi.waitFor(() => expect(sim.isPreparing()).toBe(true));
            onCancel?.();
            sim.cancel(SAM);
            await vi.waitFor(() => expect(sim.isPreparing()).toBe(true));
            return { ofHost };
        };
        const expectAdasQueued = () => {
            expect(lastCommand()).toMatchObject({ kind: 'run', senderId: ADA });
            expect(sim.committedSource()).toContain('a4');
            expect(sim.committedSource()).toContain('c2');
        };

        it('does not wait for it', async () => {
            await requeueBefore('song.sl', () =>
                onceWhileValidating(() => {
                    sim.holdGuests(false);
                    onceWhileValidating(() => sim.holdGuests(true));
                }),
            );
            expectAdasQueued();
        });

        it.each([
            ['is cancelled', () => sim.cancel(HOST), 'cancelled'],
            ['loses its file', () => sim.rename('b.sl', 'c.sl'), 'moved'],
        ])('stays when that one %s', async (_what, abandon, outcome) => {
            const { ofHost } = await requeueBefore('b.sl');
            const settled = ofHost.then(({ kind }) => kind, String);
            sim.holdGuests(false);
            abandon();
            expect(await settled).toContain(outcome);
            await settle();
            expectAdasQueued();
        });

        it('stays when that one is refused', async () => {
            await queue(SAM, NOTE);
            await queue(ADA, LEAD_NOTE);
            sim.editReplace(HOST, "$sine('a4')", "$sine('a4'");
            const ofHost = sim.run(HOST);
            sim.cancel(SAM);
            await expect(ofHost).rejects.toThrow();
            await settle();
            expectAdasQueued();
        });

        it('leaves that one be when its own file is renamed', async () => {
            const { ofHost } = await requeueBefore('b.sl');
            sim.holdGuests(false);
            sim.rename('song.sl', 'verse.sl');
            expect(await ofHost).toMatchObject({ bufferPath: 'b.sl' });
            expect(
                sim.commands.flatMap((c) =>
                    c.kind === 'run' ? [[c.senderId, c.bufferPath]] : [],
                ),
            ).toEqual([
                [HOST, 'song.sl'],
                [SAM, 'song.sl'],
                [ADA, 'song.sl'],
                [ADA, 'verse.sl'],
                [HOST, 'b.sl'],
            ]);
        });
    });
});

describe('an update still being prepared', () => {
    it.each([
        ['its sender cancels it', () => sim.cancel(SAM) === 'cancelled'],
        ['anyone cancels the sync', () => sim.runner.cancelAssetSync(ADA)],
    ])('stops on every guest when %s', async (_what, cancel) => {
        sim.holdGuests(true);
        const run = queue(SAM, NOTE);
        await vi.waitFor(() => expect(sim.isPreparing()).toBe(true));
        expect(cancel()).toBe(true);
        expect(sim.isPreparing()).toBe(false);
        expect(await run).toEqual({ kind: 'cancelled' });
        expect(sim.committedSource()).toBe(SONG);
    });

    it.each([
        ['a whole value', "$sine('c5')"],
        ['half a value', "$sine('c5"],
    ])(
        'starts over on the text it was pressed on, with %s typed since',
        async (_what, typed) => {
            await queue(SAM, NOTE);
            onceWhileValidating(() => {
                sim.editReplace(ADA, "$sine('a4')", typed);
                sim.cancel(SAM);
            });
            await queue(ADA, LEAD_NOTE);
            expect(lines(sim.committedSource())).toEqual([
                "bass: $saw('c2').track({ gain: 4 })",
                "lead: $sine('a4').track({ gain: 4 })",
            ]);
        },
    );

    it.each([
        ['a note', () => queue(SAM, NOTE)],
        ['a switch', () => switchTo(SAM, 'b.sl')],
        [
            'a note in a track with a commented-out copy',
            () => {
                const copy = "// bass: $saw('g2').track({ gain: 4 })\n";
                sim.editAt(SAM, sim.docText().length, 0, copy);
                return queue(SAM, NOTE);
            },
        ],
    ])('keeps a fader moved before a cancel of %s', async (_what, press) => {
        await press();
        onceWhileValidating(() => {
            turnUp('bass', 2);
            sim.cancel(SAM);
        });
        await queue(ADA, LEAD_NOTE);
        expect(lines(sim.committedSource())).toEqual([
            "bass: $saw('c2').track({ gain: 2 })",
            "lead: $sine('a4').track({ gain: 4 })",
        ]);
    });

    it('is too late to cancel when an earlier one is', async () => {
        await queue(SAM, NOTE);
        vi.advanceTimersByTime(LANDS_IN_MS - 200);
        let outcome: string | undefined;
        onceWhileValidating(() => {
            outcome = sim.cancel(SAM);
        });
        await queue(SAM, LEAD_NOTE);
        expect(outcome).toBe('late');
        expect(sim.committedSource()).toContain('g2');
        expect(sim.committedSource()).toContain('e4');
    });
});
