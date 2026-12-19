import { beforeEach, describe, expect, test } from 'vitest';
import { PatchRuns, type RunLane } from '../patchRuns';

let workspace: string | null;
let runs: PatchRuns;
/** What reached the engine, in order. */
let engine: string[];

beforeEach(() => {
    workspace = '/songs';
    engine = [];
    runs = new PatchRuns(() => workspace);
});

/** Starts a run of `name` that waits until `compiled` is called. */
function start(name: string, queued = false, lane: RunLane = 'user') {
    const compile = Promise.withResolvers<string>();
    const done = runs.run(
        queued,
        () => compile.promise,
        (patch) => {
            engine.push(patch);
            return `ran ${patch}`;
        },
        lane,
    );
    return {
        compiled: () => compile.resolve(name),
        done,
        fail: compile.reject,
    };
}

/** Moves a control while whatever is running runs. */
const move = (value: string) => runs.change(() => engine.push(value));

describe('a run', () => {
    test('applies what it compiled', async () => {
        const run = start('a');
        run.compiled();
        expect(await run.done).toBe('ran a');
        expect(engine).toEqual(['a']);
    });

    test.each<[string, () => void]>([
        ['a stop', () => runs.cancel()],
        ['a newer run', () => void start('b')],
        ['another workspace', () => (workspace = '/other')],
        ['a closed workspace', () => (workspace = null)],
    ])('ends without effect after %s', async (_what, act) => {
        const run = start('a');
        act();
        run.compiled();
        expect(await run.done).toBeNull();
        expect(engine).toEqual([]);
    });

    test('that fails leaves the next one alone', async () => {
        const bad = start('a');
        bad.fail(new Error('no compiler'));
        await expect(bad.done).rejects.toThrow('no compiler');
        const good = start('b');
        good.compiled();
        expect(await good.done).toBe('ran b');
    });

    test('that loses to a newer one does not end it', async () => {
        const first = start('a');
        const second = start('b');
        first.compiled();
        expect(await first.done).toBeNull();
        second.compiled();
        expect(await second.done).toBe('ran b');
    });

    test.each([
        ['for a bar or a beat', true, null],
        ['at once', false, 'ran a'],
    ])(
        'that starts %s answers a cancelled queue with %j',
        async (_when, queued, result) => {
            const run = start('a', queued);
            runs.cancelQueued();
            run.compiled();
            expect(await run.done).toBe(result);
        },
    );
});

describe('a compile', () => {
    /** Runs a compile that only its signal ends. */
    function wait(): { done: Promise<unknown>; signal: AbortSignal } {
        let signal!: AbortSignal;
        const done = runs.run(
            false,
            (given) => {
                signal = given;
                return new Promise((resolve) => {
                    given.addEventListener('abort', resolve);
                });
            },
            () => engine.push('ran'),
        );
        return { done, signal };
    }

    test.each<[string, () => void]>([
        ['a stop', () => runs.cancel()],
        ['a newer run', () => void wait()],
    ])('is told to end by %s, which ends the run', async (_what, act) => {
        const { done, signal } = wait();
        expect(signal.aborted).toBe(false);
        act();
        expect(signal.aborted).toBe(true);
        expect(await done).toBeNull();
        expect(engine).toEqual([]);
    });

    test('keeps the changes made while it waits out of the next run', async () => {
        const { done } = wait();
        move('0.5');
        runs.cancel();
        await done;
        const next = start('b');
        next.compiled();
        await next.done;
        expect(engine).toEqual(['0.5', 'b']);
    });
});

describe('a control', () => {
    test('moved while a patch compiles keeps its value after', async () => {
        const run = start('a');
        move('0.5');
        move('0.7');
        run.compiled();
        await run.done;
        expect(engine).toEqual(['0.5', '0.7', 'a', '0.5', '0.7']);
    });

    test('moved with nothing waiting moves once', async () => {
        move('0.5');
        const run = start('a');
        run.compiled();
        await run.done;
        move('0.7');
        expect(engine).toEqual(['0.5', 'a', '0.7']);
    });

    test.each<[string, () => void]>([
        ['a stopped run', () => runs.cancel()],
        ['a run that a newer one replaced', () => {}],
    ])('moved during %s is not moved by the next', async (_what, act) => {
        const first = start('a');
        move('0.5');
        act();
        const second = start('b');
        first.compiled();
        second.compiled();
        await second.done;
        expect(engine).toEqual(['0.5', 'b']);
    });

    test('that the new patch lacks stops nothing', async () => {
        const run = start('a');
        let gone = false;
        runs.change(() => {
            if (gone) {
                throw new Error('no such module');
            }
        });
        move('0.7');
        gone = true;
        run.compiled();
        expect(await run.done).toBe('ran a');
        expect(engine).toEqual(['0.7', 'a', '0.7']);
    });
});

describe('lanes', () => {
    test("a run leaves another lane's waiting run alone", async () => {
        const cue = start('cue', true, 'song');
        const mine = start('mine');
        cue.compiled();
        mine.compiled();
        expect(await cue.done).toBe('ran cue');
        expect(await mine.done).toBe('ran mine');
        expect(engine).toEqual(['cue', 'mine']);
    });

    test('a newer run ends the waiting run of its own lane', async () => {
        const first = start('a', true, 'song');
        const second = start('b', true, 'song');
        first.compiled();
        second.compiled();
        expect(await first.done).toBeNull();
        expect(await second.done).toBe('ran b');
    });

    test('a stop ends the waiting runs of every lane', async () => {
        const cue = start('cue', true, 'song');
        const mine = start('mine');
        runs.cancel();
        cue.compiled();
        mine.compiled();
        expect(await cue.done).toBeNull();
        expect(await mine.done).toBeNull();
    });

    test('a cancelled queue ends only the queued lanes', async () => {
        const cue = start('cue', true, 'song');
        const mine = start('mine');
        runs.cancelQueued();
        cue.compiled();
        mine.compiled();
        expect(await cue.done).toBeNull();
        expect(await mine.done).toBe('ran mine');
    });

    test('a control moved while both wait plays again after each', async () => {
        const cue = start('cue', true, 'song');
        const mine = start('mine');
        move('knob');
        cue.compiled();
        await cue.done;
        mine.compiled();
        await mine.done;
        expect(engine).toEqual(['knob', 'cue', 'knob', 'mine', 'knob']);
    });
});
