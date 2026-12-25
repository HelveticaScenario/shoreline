import type { ModuleSchema } from '@modular/core';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import schemasJson from '../../../../crates/modular/schemas.json';
import { createSessionSim, type SessionSim } from './sessionSim';

const schemas = schemasJson as unknown as ModuleSchema[];
const PEERS = ['host', 'g1', 'g2'] as const;
const NAMES = ['bass', 'lead', 'kick', 'pad'] as const;
const NOTES = ["'c2'", "'d2'", "'e3'"] as const;

const NUM_RUNS = Number(process.env.SHORELINE_FUZZ_RUNS ?? 150);
const SEED_ENV = process.env.SHORELINE_FUZZ_SEED ?? '20261220';

/** One track, whose note is its only value; null where it does not exist. */
interface Track {
    committed: string | null;
    live: string | null;
    /** The last editor of the difference between the two. */
    owner: string | null;
    /** What it held when it was last deleted. */
    deleted: string | null;
    /** Who left it with a syntax error, which only they fix. */
    breaker: string | null;
}

const pick = fc.nat({ max: 11 });
const edit = fc.record({
    kind: fc.constantFrom('note', 'delete', 'add', 'break' as const),
    note: pick,
    peer: pick,
    /** Whether a deletion goes key by key, and takes its line with it. */
    slow: fc.boolean(),
    track: pick,
    wholeLine: fc.boolean(),
});
type Edit = typeof edit extends fc.Arbitrary<infer T> ? T : never;
const step = fc.oneof(
    { arbitrary: edit.map((e) => ({ edit: e, run: null })), weight: 3 },
    {
        arbitrary: fc.record({
            /** An edit made while the run is checked. */
            edit: fc.option(edit),
            run: pick,
        }),
        weight: 1,
    },
);

class Session {
    readonly tracks = new Map<string, Track>();
    readonly trace: string[] = [];
    readonly sim: SessionSim;
    private duringRun: Edit | null = null;
    /** The tracks' order in the text. */
    private order: string[] = ['bass', 'lead', 'kick'];

    constructor() {
        for (const name of NAMES) {
            const live = this.order.includes(name) ? NOTES[0] : null;
            this.tracks.set(name, {
                breaker: null,
                committed: live,
                deleted: null,
                live,
                owner: null,
            });
        }
        this.sim = createSessionSim({
            guestPeerIds: PEERS.slice(1),
            hostPeerId: PEERS[0],
            initialSource: this.order.map((n) => this.lineOf(n)).join('\n'),
            schemas,
            whileValidating: () => {
                const during = this.duringRun;
                this.duringRun = null;
                if (during) {
                    this.apply(during);
                }
            },
        });
    }

    private lineOf(name: string): string {
        const { breaker, live } = this.tracks.get(name)!;
        return `${name}: $saw(${breaker ? '' : `${live})`}`;
    }

    private isBroken(): boolean {
        return [...this.tracks.values()].some((t) => t.breaker);
    }

    private set(name: string, live: string | null, peer: string): void {
        const track = this.tracks.get(name)!;
        track.live = live;
        track.owner = live === track.committed ? null : peer;
    }

    apply({ kind, note, peer: p, slow, track: t, wholeLine }: Edit): void {
        const peer = PEERS[p % PEERS.length];
        const name = NAMES[t % NAMES.length];
        const track = this.tracks.get(name)!;
        const { sim } = this;
        const line = this.lineOf(name);
        const at = sim.docText().indexOf(`${name}:`);
        const value = NOTES[note % NOTES.length];
        if (track.breaker) {
            if (track.breaker === peer) {
                sim.editAt(peer, at + line.length, 0, `${value})`);
                track.breaker = null;
                this.set(name, value, peer);
                this.trace.push(`${peer} fixes ${name} with ${value}`);
            }
        } else if (track.live === null) {
            if (kind === 'add') {
                const text = sim.docText();
                // Typing back what was deleted gives it back to its owner, as
                // undoing the deletion does.
                const choices = NOTES.filter((v) => v !== track.deleted);
                const added = choices[note % choices.length];
                this.set(name, added, peer);
                sim.editAt(peer, text.length, 0, `\n${this.lineOf(name)}`);
                this.order.push(name);
                this.trace.push(`${peer} adds ${name} with ${added}`);
            }
        } else if (kind === 'note' && value !== track.live) {
            sim.editAt(peer, at + line.indexOf('(') + 1, 4, value);
            this.set(name, value, peer);
            this.trace.push(`${peer} sets ${name} to ${value}`);
        } else if (kind === 'delete' && !(this.isBroken() && slow)) {
            const from = wholeLine && at > 0 ? at - 1 : at;
            let end = at + line.length;
            const size = slow ? 1 : end - from;
            while (end > from) {
                end -= size;
                sim.editAt(peer, end, size, '');
            }
            track.deleted = track.live;
            this.set(name, null, peer);
            this.order = this.order.filter((n) => n !== name);
            this.trace.push(
                `${peer} deletes ${name}${slow ? ' key by key' : ''}${from < at ? ' and its line' : ''}`,
            );
        } else if (
            kind === 'break' &&
            track.live === track.committed &&
            !this.isBroken()
        ) {
            sim.editAt(peer, at + line.length - 5, 5, '');
            track.breaker = peer;
            this.trace.push(`${peer} breaks ${name}`);
        }
    }

    async run(p: number, during: Edit | null): Promise<void> {
        const peer = PEERS[p % PEERS.length];
        this.trace.push(`${peer} runs${during ? ', meanwhile' : ''}`);
        if ([...this.tracks.values()].some((t) => t.breaker === peer)) {
            await expect(this.sim.run(peer)).rejects.toThrow(/execution error/);
            return;
        }
        for (const track of this.tracks.values()) {
            if (!track.breaker && (!track.owner || track.owner === peer)) {
                track.committed = track.live;
                track.owner = null;
            }
        }
        this.duringRun = during;
        await this.sim.run(peer);
    }

    check(): void {
        const context = `after:\n  ${this.trace.join('\n  ')}\n${this.sim.docText()}`;
        const playing = (this.sim.committedSource() ?? '')
            .split('\n')
            .filter((line) => /^\w/.test(line))
            .sort();
        const expected = [...this.tracks]
            .filter(([, t]) => t.committed !== null)
            .map(([name, t]) => `${name}: $saw(${t.committed})`)
            .sort();
        expect(playing, `what plays ${context}`).toEqual(expected);
        if (this.isBroken()) {
            return;
        }
        const owners: Record<string, string> = {};
        for (const [name, t] of this.tracks) {
            if (t.owner) {
                const facet =
                    t.live === null
                        ? '::delete'
                        : t.committed === null
                          ? ''
                          : '::saw.freq';
                owners[`track:${name}${facet}`] = t.owner;
            }
        }
        expect(this.sim.claimOwners(), `owners ${context}`).toEqual(owners);
    }
}

describe('tracks added, deleted, broken and edited during a run', () => {
    it('stay with whoever edited them last, and play once that performer runs', async () => {
        await fc.assert(
            fc.asyncProperty(
                fc.array(step, { maxLength: 40, size: 'max' }),
                async (steps) => {
                    const session = new Session();
                    try {
                        await session.run(0, null);
                        session.check();
                        for (const { edit: change, run } of steps) {
                            if (run !== null) {
                                await session.run(run, change);
                            } else if (change) {
                                session.apply(change);
                            }
                            session.check();
                        }
                    } finally {
                        session.sim.dispose();
                    }
                },
            ),
            {
                numRuns: NUM_RUNS,
                ...(SEED_ENV === 'random' ? {} : { seed: Number(SEED_ENV) }),
            },
        );
    }, 600_000);
});
