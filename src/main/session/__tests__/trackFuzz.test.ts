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

interface Deletion {
    by: string;
    /** How many steps of theirs it took. */
    steps: number;
    /** Whether nothing was left of its line. */
    tookLine: boolean;
    /** Whether undoing what they did last still undoes it. */
    isUndoable: boolean;
}

/** One track, whose note is its only value; null where it does not exist. */
interface Track {
    committed: string | null;
    live: string | null;
    /** The last editor of the difference between the two. */
    owner: string | null;
    /** How it was before it was last deleted. */
    deletion: (Pick<Track, 'committed' | 'live' | 'owner'> & Deletion) | null;
    /** Whether the line that it is on plays, though it may play empty. */
    linePlays: boolean;
    /** Who left it with a syntax error, which only they fix. */
    breaker: string | null;
    /**
     * Who deleted it as it plays and added it at the end. An edit of another
     * performer's to it would need theirs, so only they edit it.
     */
    mover: string | null;
}

const pick = fc.nat({ max: 11 });
const edit = fc.record({
    kind: fc.constantFrom(
        'note',
        'turn',
        'delete',
        'undo',
        'add',
        'break' as const,
    ),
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
    /** The tracks' order in the text, each deleted one where it was. */
    private order: string[] = ['bass', 'lead', 'kick'];

    constructor() {
        for (const name of NAMES) {
            const live = this.order.includes(name) ? NOTES[0] : null;
            this.tracks.set(name, {
                breaker: null,
                committed: live,
                deletion: null,
                linePlays: live !== null,
                live,
                mover: null,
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

    /**
     * Code added at the end of a line goes among what was deleted there, so
     * putting that back does not restore the text.
     */
    private forgetDeletionsAfter(name: string | undefined): void {
        const from = name === undefined ? 0 : this.order.indexOf(name) + 1;
        for (const each of this.order.slice(from)) {
            const track = this.tracks.get(each)!;
            if (track.live !== null) {
                break;
            }
            if (track.deletion) {
                track.deletion.isUndoable = false;
            }
        }
    }

    /** Undoing what `peer` did last no longer undoes a deletion. */
    private forgetDeletionsBy(peer: string): void {
        for (const track of this.tracks.values()) {
            if (track.deletion?.by === peer) {
                track.deletion.isUndoable = false;
            }
        }
    }

    apply({ kind, note, peer: p, slow, track: t, wholeLine }: Edit): void {
        const peer = PEERS[p % PEERS.length];
        const name = NAMES[t % NAMES.length];
        const track = this.tracks.get(name)!;
        const { sim } = this;
        const line = this.lineOf(name);
        const at = sim.docText().indexOf(`${name}:`);
        const value = NOTES[note % NOTES.length];
        if (track.mover && track.mover !== peer) {
            return;
        }
        if (track.breaker) {
            if (track.breaker === peer) {
                this.forgetDeletionsBy(peer);
                this.forgetDeletionsAfter(name);
                sim.editAt(peer, at + line.length, 0, `${value})`);
                track.breaker = null;
                this.set(name, value, peer);
                this.trace.push(`${peer} fixes ${name} with ${value}`);
            }
        } else if (track.live === null) {
            const isGone = track.committed !== null;
            const { deletion } = track;
            if (
                kind === 'undo' &&
                deletion?.by === peer &&
                deletion.isUndoable
            ) {
                for (let i = 0; i < deletion.steps; i++) {
                    sim.peer(peer).undo.undo();
                }
                this.forgetDeletionsBy(peer);
                this.set(name, deletion.live, peer);
                if (deletion.owner && deletion.committed === track.committed) {
                    track.owner = deletion.owner;
                }
                this.trace.push(`${peer} undoes the deletion of ${name}`);
            } else if (kind === 'add' && (!isGone || track.owner === peer)) {
                this.forgetDeletionsBy(peer);
                track.deletion = null;
                track.linePlays = false;
                this.forgetDeletionsAfter(
                    this.order.findLast((n) => this.tracks.get(n)!.live),
                );
                const text = sim.docText();
                track.mover = isGone ? peer : null;
                this.set(name, value, peer);
                sim.editAt(peer, text.length, 0, `\n${this.lineOf(name)}`);
                this.order = [...this.order.filter((n) => n !== name), name];
                this.trace.push(`${peer} adds ${name} with ${value}`);
            }
        } else if (kind === 'note' && value !== track.live) {
            this.forgetDeletionsBy(peer);
            sim.editAt(peer, at + line.indexOf('(') + 1, 4, value);
            this.set(name, value, peer);
            this.trace.push(`${peer} sets ${name} to ${value}`);
        } else if (kind === 'turn' && value !== track.live) {
            const start = at + line.indexOf('(') + 1;
            sim.hostControlEdit(peer, start, start + 4, value);
            this.set(name, value, track.owner ?? peer);
            this.trace.push(`${peer} turns ${name} to ${value}`);
        } else if (kind === 'delete' && !(this.isBroken() && slow)) {
            const from = wholeLine && at > 0 ? at - 1 : at;
            let end = at + line.length;
            const size = slow ? 1 : end - from;
            this.forgetDeletionsBy(peer);
            track.deletion = {
                by: peer,
                committed: track.committed,
                isUndoable: true,
                live: track.live,
                owner: track.owner,
                steps: (end - from) / size,
                tookLine: from < at,
            };
            while (end > from) {
                end -= size;
                sim.editAt(peer, end, size, '');
            }
            this.set(name, null, peer);
            this.trace.push(
                `${peer} deletes ${name}${slow ? ' key by key' : ''}${from < at ? ' and its line' : ''}`,
            );
        } else if (
            kind === 'break' &&
            track.live === track.committed &&
            !this.isBroken()
        ) {
            this.forgetDeletionsBy(peer);
            sim.editAt(peer, at + line.length - 5, 5, '');
            track.breaker = peer;
            this.trace.push(`${peer} breaks ${name}`);
        }
    }

    async run(p: number, during: Edit | null): Promise<void> {
        const peer = PEERS[p % PEERS.length];
        this.trace.push(`${peer} runs${during ? ', meanwhile' : ''}`);
        if ([...this.tracks.values()].some((t) => t.breaker === peer)) {
            await expect(this.sim.run(peer)).rejects.toThrow(/not finished/);
            return;
        }
        for (const track of this.tracks.values()) {
            const { deletion } = track;
            if (track.live === null && deletion?.by === peer) {
                if (track.linePlays === deletion.tookLine) {
                    // Its line plays or stops playing, so putting it back is
                    // another edit.
                    deletion.owner = null;
                }
                track.linePlays = !deletion.tookLine;
            }
            const isHeld = track.mover && track.mover !== peer;
            if (
                !track.breaker &&
                !isHeld &&
                (!track.owner || track.owner === peer)
            ) {
                track.committed = track.live;
                track.linePlays ||= track.live !== null;
                track.mover = null;
                track.owner = null;
            }
        }
        this.duringRun = during;
        await this.sim.run(peer);
    }

    context(): string {
        return `after:\n  ${this.trace.join('\n  ')}\n${this.sim.docText()}`;
    }

    check(): void {
        const playing = (this.sim.committedSource() ?? '')
            .split('\n')
            .filter((line) => /^\w/.test(line))
            .sort();
        const expected = [...this.tracks]
            .filter(([, t]) => t.committed !== null)
            .map(([name, t]) => `${name}: $saw(${t.committed})`)
            .sort();
        expect(playing, 'what plays').toEqual(expected);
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
        expect(this.sim.claimOwners(), 'owners').toEqual(owners);
    }
}

describe('tracks added, deleted, broken and edited during a run', () => {
    it('stay with whoever typed in them last, and play once that performer runs', async () => {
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
                    } catch (error) {
                        const reason =
                            error instanceof Error
                                ? error.message
                                : String(error);
                        throw new Error(`${reason}\n${session.context()}`, {
                            cause: error,
                        });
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
