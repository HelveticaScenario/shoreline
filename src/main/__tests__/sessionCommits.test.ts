import * as fc from 'fast-check';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SessionPlaybackCommand } from '../../shared/sessionTypes';
import { SessionCommits } from '../sessionCommits';

const run = (seq: number, senderId = 'peer') =>
    ({ kind: 'run', senderId, seq }) as SessionPlaybackCommand;
const stop = { kind: 'stop' } as SessionPlaybackCommand;

const NUM_RUNS = Number(process.env.SHORELINE_FUZZ_RUNS ?? 100);
const SEED_ENV = process.env.SHORELINE_FUZZ_SEED ?? '20261219';
const SEED = SEED_ENV === 'random' ? undefined : Number(SEED_ENV);

/** Whether `promise` has settled once pending callbacks have run. */
async function hasSettled(promise: Promise<unknown>): Promise<boolean> {
    let settled = false;
    void promise.then(() => {
        settled = true;
    });
    for (let i = 0; i < 5; i += 1) {
        await Promise.resolve();
    }
    return settled;
}

function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => {
        resolve = done;
    });
    return { promise, resolve };
}

afterEach(() => {
    vi.useRealTimers();
});

describe('staging the next session run', () => {
    it('goes ahead at once with no run on its way', async () => {
        await expect(hasSettled(new SessionCommits().idle())).resolves.toBe(
            true,
        );
    });

    it('waits for every forwarded run to commit', async () => {
        const commits = new SessionCommits();
        commits.forwarded(run(1));
        commits.forwarded(run(2));
        const idle = commits.idle();
        const second = deferred();
        const committing = commits.commit(2, () => second.promise);
        void commits.commit(1, () => Promise.resolve());
        await expect(hasSettled(idle)).resolves.toBe(false);
        second.resolve();
        await committing;
        await expect(hasSettled(idle)).resolves.toBe(true);
    });

    it('ignores runs it never forwarded', async () => {
        const commits = new SessionCommits();
        commits.forwarded(run(1));
        const idle = commits.idle();
        await commits.commit(undefined, () => Promise.resolve());
        await expect(hasSettled(idle)).resolves.toBe(false);
    });

    it('goes ahead once a stop drops the runs before it', async () => {
        const commits = new SessionCommits();
        commits.forwarded(run(1));
        const idle = commits.idle();
        commits.forwarded(stop);
        await expect(hasSettled(idle)).resolves.toBe(true);
    });

    it('waits once for a run the renderer never commits, then forgets it', async () => {
        vi.useFakeTimers();
        const commits = new SessionCommits();
        commits.forwarded(run(1));
        const idle = commits.idle();
        await vi.advanceTimersByTimeAsync(1_999);
        await expect(hasSettled(idle)).resolves.toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        await expect(hasSettled(idle)).resolves.toBe(true);
        await expect(hasSettled(commits.idle())).resolves.toBe(true);
    });
});

describe('committing forwarded runs', () => {
    it('commits a burst of runs in order, none cancelling another', async () => {
        const commits = new SessionCommits();
        for (const seq of [4, 5, 6]) {
            commits.forwarded(run(seq));
        }
        const order: number[] = [];
        const compiling = deferred();
        const last = commits.commit(6, async () => {
            order.push(6);
        });
        const middle = commits.commit(5, async () => {
            order.push(5);
        });
        const first = commits.commit(4, async () => {
            await compiling.promise;
            order.push(4);
        });
        await expect(hasSettled(last)).resolves.toBe(false);
        compiling.resolve();
        await Promise.all([first, middle, last]);
        expect(order).toEqual([4, 5, 6]);
    });

    it('waits past the lost limit for an earlier run still compiling', async () => {
        vi.useFakeTimers();
        const commits = new SessionCommits();
        commits.forwarded(run(1));
        commits.forwarded(run(2));
        const compiling = deferred();
        const first = commits.commit(1, () => compiling.promise);
        const second = commits.commit(2, () => Promise.resolve('two'));
        await vi.advanceTimersByTimeAsync(5_000);
        await expect(hasSettled(second)).resolves.toBe(false);
        compiling.resolve();
        await first;
        await expect(second).resolves.toBe('two');
    });

    it('commits once an earlier run that never arrives counts as lost', async () => {
        vi.useFakeTimers();
        const commits = new SessionCommits();
        commits.forwarded(run(1));
        commits.forwarded(run(2));
        const second = commits.commit(2, () => Promise.resolve('two'));
        await vi.advanceTimersByTimeAsync(1_999);
        await expect(hasSettled(second)).resolves.toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        await expect(second).resolves.toBe('two');
    });

    it('commits runs one at a time in seq order whatever order they arrive in', async () => {
        await fc.assert(
            fc.asyncProperty(
                fc
                    .uniqueArray(fc.integer({ min: 1, max: 50 }), {
                        minLength: 1,
                        maxLength: 8,
                    })
                    .chain((seqs) =>
                        fc.tuple(
                            fc.constant(seqs),
                            fc.shuffledSubarray(seqs, {
                                minLength: seqs.length,
                                maxLength: seqs.length,
                            }),
                            fc.array(fc.integer({ min: 0, max: 3 }), {
                                minLength: seqs.length,
                                maxLength: seqs.length,
                            }),
                        ),
                    ),
                async ([seqs, arrival, ticks]) => {
                    const commits = new SessionCommits();
                    for (const seq of seqs) {
                        commits.forwarded(run(seq));
                    }
                    const order: number[] = [];
                    let running = 0;
                    const done = arrival.map((seq, i) =>
                        commits.commit(seq, async () => {
                            running += 1;
                            expect(running).toBe(1);
                            for (let t = 0; t < ticks[i]; t += 1) {
                                await Promise.resolve();
                            }
                            order.push(seq);
                            running -= 1;
                        }),
                    );
                    await Promise.all(done);
                    expect(order).toEqual([...seqs].sort((a, b) => a - b));
                    await expect(hasSettled(commits.idle())).resolves.toBe(
                        true,
                    );
                },
            ),
            { numRuns: NUM_RUNS, seed: SEED },
        );
    });
});

describe('the sender of a forwarded run', () => {
    it('is known while the run waits and commits, and forgotten after', async () => {
        const commits = new SessionCommits();
        commits.forwarded(run(1, 'ana'));
        commits.forwarded(run(2, 'ben'));
        expect(commits.senderOf(1)).toBe('ana');
        expect(commits.senderOf(2)).toBe('ben');
        expect(commits.senderOf(3)).toBeUndefined();
        expect(commits.senderOf(undefined)).toBeUndefined();
        const seen: (string | undefined)[] = [];
        await commits.commit(1, async () => {
            seen.push(commits.senderOf(1));
        });
        expect(seen).toEqual(['ana']);
        expect(commits.senderOf(1)).toBeUndefined();
        expect(commits.senderOf(2)).toBe('ben');
    });

    it('is forgotten when a stop or leaving drops the run', () => {
        const commits = new SessionCommits();
        commits.forwarded(run(1, 'ana'));
        commits.forwarded(stop);
        expect(commits.senderOf(1)).toBeUndefined();
        commits.forwarded(run(2, 'ben'));
        commits.clear();
        expect(commits.senderOf(2)).toBeUndefined();
    });
});
