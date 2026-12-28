import { describe, expect, it } from 'vitest';
import { bare, begin, type Edit, makeAll, sim, type Undo } from './undoneSteps';

/** Someone updates the patch, or leaves the session and comes back. */
export type Turn = readonly [who: string, what: 'leaves' | 'plays' | 'rejoins'];

/** What each performer's update plays, and what of the patch each one holds. */
export interface Left {
    /** Null for one that does not play, or that needs someone else's edits. */
    readonly ann: string | null;
    readonly ben: string | null;
    /** Whose edits Ann's update needs. */
    readonly annNeeds?: readonly string[];
    readonly holds?: Readonly<Record<string, string>>;
    /** The patch that everyone sees. */
    readonly text?: string;
}

export type Case = readonly [
    what: string,
    playing: string,
    steps: readonly (Edit | Turn | Undo)[],
    left: Left,
];

function left() {
    const playsOf = (who: string) => {
        const { needs, problems, source } = sim.preview(who);
        const isReady = needs.length === 0 && problems.length === 0;
        return isReady && source !== null ? bare(source) : null;
    };
    return {
        ann: playsOf('ann'),
        annNeeds: sim.preview('ann').needs.map(({ author }) => author),
        ben: playsOf('ben'),
        holds: sim.claimOwners(),
        text: bare(sim.docText()),
    };
}

const isTurn = (step: Edit | Turn | Undo): step is Turn =>
    step[1] === 'leaves' || step[1] === 'plays' || step[1] === 'rejoins';

async function take(step: Edit | Turn | Undo, isTyped: boolean): Promise<void> {
    const [who] = step;
    // Each step is one to undo.
    sim.peer(who).undo.stopCapturing();
    if (!isTurn(step)) {
        makeAll([step], isTyped);
    } else if (step[1] === 'plays') {
        await sim.run(who);
    } else {
        (step[1] === 'leaves' ? sim.disconnect : sim.reconnect)(who);
    }
}

/** Has a test of each case, with code typed key by key and pasted. */
export function check(what: string, cases: readonly Case[]): void {
    describe.each([
        ['typed', true],
        ['pasted', false],
    ])(`${what}, %s`, (_, isTyped) => {
        it.each(cases)('%s', async (_what, playing, steps, expected) => {
            await begin(playing);
            for (const step of steps) {
                await take(step, isTyped);
            }
            const { ann, ben, holds, text } = expected;
            const now = left();
            // That someone holds more than a case says is no match either.
            expect(now.holds).toEqual(holds ?? now.holds);
            expect(now).toMatchObject({
                ...expected,
                ann: ann && bare(ann),
                ben: ben && bare(ben),
                ...(text !== undefined && { text: bare(text) }),
            });
        });
    });
}
