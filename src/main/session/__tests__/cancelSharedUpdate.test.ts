/**
 * One queued update can hold several people's runs. Taking one person's out
 * leaves the others' as they were pressed, on whatever plays by then.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SemanticControlIntent } from '../../../shared/sessionTypes';
import { createSessionSim, type SessionSim } from './sessionSim';

const HOST = 'host';
const SAM = 'sam';
const ADA = 'ada';
const SONG =
    "bass: $saw('c2').track({ gain: 4 })\nlead: $sine('e4').track({ gain: 4 })\n";
const B_SIDE = "kick: $saw('c1').track({ gain: 4 })\n";
const BAR_MS = 2_000;

let sim: SessionSim;
let whileValidating: (() => void) | undefined;

beforeEach(async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    whileValidating = undefined;
    sim = createSessionSim({
        guestPeerIds: [SAM, ADA],
        hostPeerId: HOST,
        initialSource: SONG,
        whileValidating: () => whileValidating?.(),
    });
    sim.docs.ensureDoc('b.sl', B_SIDE);
    await sim.run(HOST);
    vi.advanceTimersByTime(100);
});

afterEach(() => {
    sim.dispose();
    vi.useRealTimers();
});

const settle = () => vi.advanceTimersByTimeAsync(0);
/** The statements of `source`. */
const lines = (source: string | null) => source?.match(/[^\n;]+/g);
const lastCommand = () => sim.commands.at(-1)!;
/** `peer` makes these replacements and queues them for the next bar. */
const queue = (peer: string, ...edits: [from: string, to: string][]) => {
    for (const [from, to] of edits) {
        sim.editReplace(peer, from, to);
    }
    return sim.run(peer, 'NextBar');
};
const switchTo = (peer: string, path: string) => sim.run(peer, 'NextBar', path);
/** Has the next run stop while it is checked, to act before it commits. */
const onceWhileValidating = (act: () => void) => {
    whileValidating = () => {
        whileValidating = undefined;
        act();
    };
};
const turnUp = (trackKey: string, value: number, bufferPath = 'song.sl') => {
    const intent: SemanticControlIntent = {
        action: { type: 'gain', value },
        bufferPath,
        kind: 'mixer',
        trackKey,
    };
    sim.playback.applyLiveControlToCommitted(bufferPath, intent);
};
const NOTE: [string, string] = ["$saw('c2')", "$saw('g2')"];
const LEAD_NOTE: [string, string] = ["$sine('e4')", "$sine('a4')"];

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

    it('tells whoever changed only what the cancelled one added', async () => {
        await queue(SAM, ['bass:', "pad: $sine('e3')\nbass:"]);
        await queue(ADA, ["$sine('e3')", "$sine('a3')"]);
        sim.cancel(SAM);
        await settle();
        expect(lastCommand().kind).toBe('cancel');
        expect(sim.dropped).toEqual([
            { cancelledBy: SAM, isPartial: false, senderId: ADA },
        ]);
    });

    it('plays the rest of an update that partly built on it', async () => {
        await queue(SAM, ['bass:', "pad: $sine('e3')\nbass:"]);
        await queue(ADA, ["$sine('e3')", "$sine('a3')"], LEAD_NOTE);
        sim.cancel(SAM);
        await settle();
        expect(sim.committedSource()).toContain('a4');
        expect(sim.committedSource()).not.toContain('pad');
        expect(sim.dropped).toEqual([
            { cancelledBy: SAM, isPartial: true, senderId: ADA },
        ]);
    });

    it('says nothing to someone who only pressed Update', async () => {
        await queue(SAM, NOTE);
        await sim.run(ADA, 'NextBar');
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
            vi.advanceTimersByTime(2 * BAR_MS);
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

    it('keeps a fader moved in a buffer two people switched to', async () => {
        await switchTo(SAM, 'b.sl');
        await switchTo(ADA, 'b.sl');
        turnUp('kick', 2, 'b.sl');
        sim.cancel(SAM);
        await settle();
        expect(sim.committedSource()).toBe(B_SIDE.replace('4', '2'));
    });

    it('is nothing once its buffer is gone', async () => {
        await switchTo(SAM, 'b.sl');
        sim.playback.deletePath('song.sl');
        expect(sim.cancel(SAM)).toBe('cancelled');
        expect(lastCommand().kind).toBe('stop');
        expect(sim.playback.isPlaying()).toBe(false);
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

    it('is whoever has retyped it since', async () => {
        await queue(SAM, NOTE);
        sim.editReplace(ADA, 'g2', 'a2');
        sim.cancel(SAM);
        expect(Object.values(sim.claimOwners())).toEqual([ADA]);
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
});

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
        expect(sim.dropped).toEqual([
            { cancelledBy: HOST, isPartial: false, senderId: ADA },
        ]);
    });

    it('is theirs to cancel too', async () => {
        await requeueHeld();
        expect(sim.cancel(ADA)).toBe('cancelled');
        await settle();
        expect(lastCommand().kind).toBe('cancel');
        expect(sim.isPreparing()).toBe(false);
        expect(sim.dropped).toEqual([]);
    });

    it('plays with an update committed before it', async () => {
        await queue(SAM, NOTE);
        await queue(ADA, LEAD_NOTE);
        sim.cancel(SAM);
        await sim.run(HOST);
        expect(sim.committedSource()).toContain('a4');
        expect(sim.committedSource()).toContain('c2');
    });

    it('waits for one that is then abandoned', async () => {
        await queue(SAM, NOTE);
        await queue(ADA, LEAD_NOTE);
        sim.holdGuests(true);
        const ofHost = sim.run(HOST);
        await vi.waitFor(() => expect(sim.isPreparing()).toBe(true));
        sim.cancel(SAM);
        await vi.waitFor(() => expect(sim.isPreparing()).toBe(true));
        sim.holdGuests(false);
        sim.runner.cancelAssetSync(HOST);
        expect(await ofHost).toEqual({ kind: 'cancelled' });
        await settle();
        expect(lastCommand()).toMatchObject({ kind: 'run', senderId: ADA });
        expect(sim.committedSource()).toContain('a4');
        expect(sim.committedSource()).toContain('c2');
    });
});

describe('an update still being prepared', () => {
    it('stops on every guest when its sender cancels it', async () => {
        sim.holdGuests(true);
        const run = queue(SAM, NOTE);
        await vi.waitFor(() => expect(sim.isPreparing()).toBe(true));
        expect(sim.cancel(SAM)).toBe('cancelled');
        expect(sim.isPreparing()).toBe(false);
        expect(await run).toEqual({ kind: 'cancelled' });
        expect(sim.committedSource()).toBe(SONG);
    });

    it('is too late to cancel when an earlier one is', async () => {
        await queue(SAM, NOTE);
        vi.advanceTimersByTime(BAR_MS + 120 - 200);
        onceWhileValidating(() => expect(sim.cancel(SAM)).toBe('late'));
        await queue(SAM, LEAD_NOTE);
        expect(sim.committedSource()).toContain('g2');
        expect(sim.committedSource()).toContain('e4');
    });
});
