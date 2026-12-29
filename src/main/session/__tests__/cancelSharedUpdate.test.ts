/**
 * One queued update can hold several people's runs. Taking one person's out
 * leaves the others' as they were pressed, on whatever plays by then.
 */
import { describe, expect, it, vi } from 'vitest';
import {
    ADA,
    B_SIDE,
    HOST,
    LANDS_IN_MS,
    lastCommand,
    LEAD_ROOT,
    LEAD_NOTE,
    lines,
    NOTE,
    onceWhileValidating,
    queue,
    ROOT,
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

describe("what is left of a queued update without one person's runs", () => {
    it('keeps a change to another part of the same track', async () => {
        await queue(SAM, NOTE);
        await queue(ADA, ['gain: 4', 'gain: 3']);
        sim.cancel(SAM);
        await settle();
        expect(sim.committedSource()).toContain(
            "bass: $saw('c2').track({ gain: 3 })",
        );
        expect(sim.dropped).toEqual([]);
    });

    it('keeps one track replaced by another, in its place', async () => {
        await queue(SAM, LEAD_NOTE);
        await queue(ADA, [
            "bass: $saw('c2').track({ gain: 4 })",
            "sub: $sine('c1')",
        ]);
        sim.cancel(SAM);
        await settle();
        expect(lines(sim.committedSource())).toEqual([
            "sub: $sine('c1')",
            "lead: $sine('e4').track({ gain: 4 })",
        ]);
    });

    it("keeps another's change once the file is renamed", async () => {
        await queue(SAM, NOTE);
        await queue(ADA, LEAD_NOTE);
        sim.rename('song.sl', 'verse.sl');
        sim.cancel(SAM);
        await settle();
        expect(lastCommand()).toMatchObject({
            bufferPath: 'verse.sl',
            kind: 'run',
            senderId: ADA,
        });
        expect(sim.committedSource()).toContain('c2');
        expect(sim.committedSource()).toContain('a4');
    });

    it('keeps a switch to another buffer waiting as it was', async () => {
        await queue(SAM, NOTE);
        await switchTo(ADA, 'b.sl');
        const sent = sim.commands.length;
        expect(sim.cancel(SAM)).toBe('cancelled');
        await settle();
        expect(sim.commands).toHaveLength(sent);
        expect(sim.committedSource()).toBe(B_SIDE);
    });

    it('keeps a deletion made in a switch back to what plays', async () => {
        await switchTo(SAM, 'b.sl');
        await queue(ADA, ["lead: $sine('e4').track({ gain: 4 })\n", '']);
        sim.cancel(SAM);
        await settle();
        expect(lastCommand()).toMatchObject({ kind: 'run', senderId: ADA });
        expect(sim.committedSource()).not.toContain('lead');
    });

    it('tells whoever used a name only the cancelled one declares', async () => {
        await queue(SAM, ROOT);
        await queue(ADA, LEAD_ROOT);
        sim.cancel(SAM);
        await settle();
        expect(lastCommand().kind).toBe('cancel');
        expect(sim.committedSource()).toBe(SONG);
        expect(sim.dropped).toEqual([{ cancelledBy: SAM, senderId: ADA }]);
        expect(Object.values(sim.claimOwners()).toSorted()).toEqual([ADA, SAM]);
    });

    it("keeps a new track that is another's by now", async () => {
        await queue(SAM, ['bass:', "pad: $sine('e3')\nbass:"]);
        await queue(ADA, ["$sine('e3')", "$sine('a3')"], LEAD_NOTE);
        sim.cancel(SAM);
        await settle();
        expect(sim.committedSource()).toContain("pad: $sine('a3')");
        expect(sim.committedSource()).toContain('a4');
        expect(sim.dropped).toEqual([]);
    });

    it('can be left out a second time', async () => {
        await queue(SAM, NOTE);
        await queue(ADA, LEAD_NOTE);
        sim.cancel(SAM);
        await settle();
        await queue(HOST, ['gain: 4', 'gain: 3']);
        sim.cancel(HOST);
        await settle();
        expect(lines(sim.committedSource())).toEqual([
            "bass: $saw('c2').track({ gain: 4 })",
            "lead: $sine('a4').track({ gain: 4 })",
        ]);
        expect(sim.dropped).toEqual([]);
    });

    it.each([
        ['only pressed Update', () => queue(ADA)],
        ['put the note back', () => queue(ADA, ["$saw('g2')", "$saw('c2')"])],
    ])('says nothing to someone who %s', async (_what, press) => {
        await queue(SAM, NOTE);
        await press();
        sim.cancel(SAM);
        await settle();
        expect(lastCommand().kind).toBe('cancel');
        expect(sim.dropped).toEqual([]);
    });
});

describe('what plays on after a cancel', () => {
    it.each([
        ['cancelled', true, 120],
        ['left to play', false, 90],
    ])(
        'is at the tempo of what plays: %s',
        async (_what, isCancelled, tempo) => {
            await queue(SAM, ['bass:', '$setTempo(90)\nbass:']);
            if (isCancelled) {
                sim.cancel(SAM);
            }
            const [engine] = vi.mocked(sim.bridge.onClockConfig).mock.lastCall!;
            expect(engine?.nextTempo ?? engine?.tempo).toBe(tempo);
            vi.advanceTimersByTime(2 * LANDS_IN_MS);
            expect(sim.playback.getClock().tempo).toBe(tempo);
        },
    );

    it('is the buffer it was', async () => {
        await switchTo(SAM, 'b.sl');
        sim.cancel(SAM);
        expect(sim.playback.getActiveBufferPath()).toBe('song.sl');
        expect(sim.committedSource()).toBe(SONG);
    });

    it.each([
        ['a new note waits', () => queue(SAM, NOTE)],
        ['a switch waits', () => switchTo(SAM, 'b.sl')],
        [
            'its removal waits',
            () => queue(SAM, ["bass: $saw('c2').track({ gain: 4 })\n", '']),
        ],
    ])('has a fader moved while %s', async (_what, press) => {
        await press();
        turnUp('bass', 2);
        sim.cancel(SAM);
        expect(lastCommand()).toMatchObject({
            playing: { source: SONG.replace('gain: 4', 'gain: 2') },
        });
    });

    it.each([
        ['is checked', true],
        ['waits', false],
    ])(
        "keeps a fader moved while another's update %s",
        async (_what, isEarly) => {
            await queue(SAM, NOTE);
            if (isEarly) {
                onceWhileValidating(() => turnUp('bass', 2));
            }
            await queue(ADA, LEAD_NOTE);
            if (!isEarly) {
                turnUp('bass', 2);
            }
            sim.cancel(SAM);
            await settle();
            expect(sim.committedSource()).toContain(
                "bass: $saw('c2').track({ gain: 2 })",
            );
            expect(sim.committedSource()).toContain('a4');
        },
    );

    it.each([
        ['just before', [() => turnUp('pad', 2), () => sim.cancel(SAM)]],
        ['just after', [() => sim.cancel(SAM), () => turnUp('pad', 2)]],
    ])(
        "keeps a fader moved %s on a track another's update adds",
        async (_when, acts) => {
            await queue(SAM, NOTE);
            const pad = "pad: $sine('e3').track({ gain: 4 })";
            await queue(ADA, ['lead:', `${pad}\nlead:`]);
            acts.forEach((act) => act());
            await settle();
            expect(sim.committedSource()).toContain(pad.replace('4', '2'));
        },
    );

    it('keeps a fader moved in a buffer two people switched to', async () => {
        await switchBoth();
        turnUp('kick', 2, 'b.sl');
        sim.cancel(SAM);
        await settle();
        expect(lines(sim.committedSource())).toEqual(
            lines(B_SIDE.replace('4', '2')),
        );
    });

    it('goes by the new name of a renamed file', async () => {
        await queue(SAM, NOTE);
        sim.rename('song.sl', 'verse.sl');
        sim.cancel(SAM);
        expect(lastCommand()).toMatchObject({
            kind: 'cancel',
            playing: { bufferPath: 'verse.sl' },
        });
    });

    it('is nothing once its buffer is gone', async () => {
        await queue(ADA, NOTE);
        await switchTo(SAM, 'b.sl');
        sim.remove('song.sl');
        expect(sim.cancel(SAM)).toBe('cancelled');
        await settle();
        expect(lastCommand().kind).toBe('stop');
        expect(sim.playback.getActiveBufferPath()).toBeNull();
    });
});

describe('who the edits of a cancelled update belong to', () => {
    it('is whoever deleted a track, as before', async () => {
        await queue(SAM, [
            "lead: $sine('e4').track({ gain: 4 })",
            "pad: $sine('e3')",
        ]);
        sim.cancel(SAM);
        await sim.run(HOST);
        expect(sim.committedSource()).toContain('lead');
        expect(sim.committedSource()).not.toContain('pad');
    });

    it('is whoever put a new track in the place of a deleted one', async () => {
        await queue(SAM, ["lead: $sine('e4').track({ gain: 4 })\n", '']);
        sim.editAt(ADA, sim.docText().length, 0, "lead: $sine('d5')\n");
        await sim.run(ADA, 'NextBar');
        sim.cancel(ADA);
        await settle();
        expect(sim.claimOwners()).toEqual({ 'track:lead': ADA });
        await sim.run(HOST);
        expect(sim.committedSource()).not.toContain('lead');
    });

    it('is whoever has retyped it since', async () => {
        await queue(SAM, NOTE);
        sim.editReplace(ADA, 'g2', 'a2');
        sim.cancel(SAM);
        expect(Object.values(sim.claimOwners())).toEqual([ADA]);
    });

    it('is whoever retyped it for the same update', async () => {
        await queue(SAM, NOTE);
        await queue(ADA, ["$saw('g2')", "$saw('a2')"]);
        sim.cancel(ADA);
        await settle();
        expect(Object.values(sim.claimOwners())).toEqual([ADA]);
        await sim.run(SAM);
        expect(sim.committedSource()).toContain('g2');
    });

    it('is whoever made them in a buffer two people switched to', async () => {
        await switchBoth();
        sim.cancel(SAM);
        await settle();
        expect(Object.values(sim.claimOwners('b.sl'))).toEqual([SAM]);
        await sim.run(HOST, 'Immediate', 'b.sl');
        expect(sim.committedSource()).toContain('c1');
    });

    it('is still its owner once the file is renamed', async () => {
        await queue(SAM, NOTE);
        sim.rename('song.sl', 'verse.sl');
        sim.cancel(SAM);
        expect(Object.values(sim.claimOwners('verse.sl'))).toEqual([SAM]);
        await sim.run(ADA, 'Immediate', 'verse.sl');
        expect(sim.committedSource()).toContain('c2');
    });

    it('holds for edits made in what plays while a switch waits', async () => {
        sim.editReplace(SAM, 'c2', 'g2');
        await switchTo(HOST, 'b.sl');
        sim.editReplace(ADA, 'e4', 'a4');
        expect(sim.claimOwners()).toEqual({});
        sim.cancel(HOST);
        expect(Object.values(sim.claimOwners()).toSorted()).toEqual([ADA, SAM]);
        await sim.run(HOST);
        expect(lines(sim.committedSource())).toEqual(lines(SONG));
    });

    it('holds for code left unfinished while a switch waits', async () => {
        await switchTo(HOST, 'b.sl');
        sim.editReplace(ADA, "$sine('e4')", "$sine('a4'");
        sim.cancel(HOST);
        await queue(SAM, NOTE);
        expect(lines(sim.committedSource())).toEqual([
            "bass: $saw('g2').track({ gain: 4 })",
            "lead: $sine('e4').track({ gain: 4 })",
        ]);
    });
});
