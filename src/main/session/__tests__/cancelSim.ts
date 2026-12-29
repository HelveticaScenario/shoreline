/**
 * A host, Sam and Ada whose song has just begun to play, on a fake clock. A
 * test file calls `withPlayingSong` once.
 */
import { afterEach, beforeEach, vi } from 'vitest';
import { createSessionSim, type SessionSim } from './sessionSim';

export const HOST = 'host';
export const SAM = 'sam';
export const ADA = 'ada';
export const SONG =
    "bass: $saw('c2').track({ gain: 4 })\nlead: $sine('e4').track({ gain: 4 })\n";
/** What `b.sl` holds. */
export const B_SIDE = "kick: $saw('c1').track({ gain: 4 })\n";
/** From queueing to the next bar. */
export const LANDS_IN_MS = 2_120;

type Replacement = [from: string, to: string];
export const NOTE: Replacement = ["$saw('c2')", "$saw('g2')"];
export const LEAD_NOTE: Replacement = ["$sine('e4')", "$sine('a4')"];
/** A name, and a note that needs it. */
export const ROOT: Replacement = ['bass:', "const root = 'g3'\nbass:"];
export const LEAD_ROOT: Replacement = ["$sine('e4')", '$sine(root)'];

export let sim: SessionSim;
let whileValidating: (() => void) | undefined;

export function withPlayingSong(): void {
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
}

/** Has the next run stop while it is checked, to act before it commits. */
export const onceWhileValidating = (act: () => void): void => {
    whileValidating = () => {
        whileValidating = undefined;
        act();
    };
};

export const settle = () => vi.advanceTimersByTimeAsync(0);
export const lastCommand = () => sim.commands.at(-1)!;

/** The statements of `source`. */
export const lines = (source: string | null) => source?.match(/[^\n;]+/g);

/** `peer` makes these replacements and queues them for the next bar. */
export const queue = (peer: string, ...edits: Replacement[]) => {
    for (const [from, to] of edits) {
        sim.editReplace(peer, from, to);
    }
    return sim.ask(peer, 'NextBar');
};

export const switchTo = (peer: string, path: string) =>
    sim.run(peer, 'NextBar', path);

/** Ada switches to `b.sl`, then Sam to a note he changes there. */
export const switchBoth = async () => {
    await switchTo(ADA, 'b.sl');
    const start = B_SIDE.indexOf('c1');
    const edit = { end: start + 2, start, text: 'g1' };
    sim.docs.applyHostAtomicEdits('b.sl', [edit], SAM);
    await switchTo(SAM, 'b.sl');
};

/** Someone moves a track's fader. */
export const turnUp = (
    trackKey: string,
    value: number,
    bufferPath = 'song.sl',
): void => {
    sim.moveControl({
        action: { type: 'gain', value },
        bufferPath,
        kind: 'mixer',
        trackKey,
    });
};
