import { pathToFileURL } from 'node:url';
import type { PatchGraph, QueuedTrigger } from '@modular/core';
import { describe, expect, it, vi } from 'vitest';
import { transpile } from '../../lsp/__tests__/tscCompiler';
import type { DslExecuteRequest } from '../../shared/ipcTypes';
import { AppliedPatchState } from '../appliedPatchState';
import { createSlotRuns } from '../slotRuns';
import type { SlotRunHost } from '../slotRunHost';
import { SubmittedRuns } from '../submittedRuns';
import { VideoTapSlots } from '../videoTapSlots';
import { sliderText } from './playedRunsFixture';

/** An engine with one staged-patch slot, applying every update at once. */
class FakeEngine {
    applied = 0;
    cancelled = 0;
    staged: number | null = null;
    committed: number[] = [];
    sent: number[] = [];
    /** Whether a prepare elsewhere takes the staged slot before the commit. */
    supersedePrepares = false;
    private nextId = 1;

    getTransportState() {
        return {
            lastAppliedUpdateId: this.applied,
            lastCancelledUpdateId: this.cancelled,
            linkEnabled: false,
        };
    }
    async preparePatchAsync(_patch: PatchGraph, _stamp: number) {
        const updateId = this.nextId++;
        this.staged = this.supersedePrepares ? this.nextId++ : updateId;
        return { errors: [], updateId };
    }
    commitPreparedPatch(updateId: number, trigger?: QueuedTrigger) {
        if (this.staged !== updateId) {
            return false;
        }
        this.staged = null;
        this.committed.push(updateId);
        this.apply(updateId, trigger);
        return true;
    }
    discardPreparedPatch(updateId?: number) {
        if (updateId === undefined || updateId === this.staged) {
            this.staged = null;
        }
    }
    updatePatch(_patch: PatchGraph, trigger?: QueuedTrigger) {
        const updateId = this.nextId++;
        this.sent.push(updateId);
        this.apply(updateId, trigger);
        return { errors: [], updateId };
    }
    /** A queued update waits for `landQueued` or `cancelQueued`. */
    queued: number | null = null;
    private apply(updateId: number, trigger?: QueuedTrigger) {
        if (trigger === 'NextBar') {
            this.queued = updateId;
        } else {
            this.applied = updateId;
        }
    }
    landQueued() {
        this.applied = this.queued ?? this.applied;
        this.queued = null;
    }
    cancelQueued() {
        this.cancelled = this.queued ?? this.cancelled;
        this.queued = null;
    }
    beginPatchUpdate = () => 0;
    getModuleParams = () => ({});
    getWavCacheSnapshot = () => [];
    setWavWorkspace = () => {};
    mixerGates = () => null;
}

function harness() {
    const engine = new FakeEngine();
    const compiledUris: (string | undefined)[] = [];
    const lspSupervisor = {
        async compileForRuntime({
            source,
            uri,
        }: {
            source: string;
            uri?: string;
        }) {
            compiledUris.push(uri);
            const output = transpile(source);
            return {
                jsCode: output.outputText
                    .replace(/(?:^|\n)\/\/# sourceMappingURL=\S*\s*$/, '\n')
                    .replace(/^"use strict";/, ''),
                sourceMapText: output.sourceMapText ?? '',
                status: 'ok',
            };
        },
        updateRunRecords: vi.fn(),
    };
    const history = { noteSubmitted: vi.fn() };
    const host = {
        activeWorkspaceRoot: () => '/ws',
        appliedPatch: new AppliedPatchState(),
        buildExecutionOptions: () => ({ sampleRate: 48_000 }),
        history,
        lspSupervisor,
        maxBaselineRetries: 2,
        playedRuns: { submitted: vi.fn() },
        remapOptions: {},
        submittedRuns: new SubmittedRuns(),
        synth: engine,
        videoTapSlots: new VideoTapSlots(),
    } as unknown as SlotRunHost;
    const runs = createSlotRuns(host);

    /** Moves slider `cut` of buffer `sourceId`'s patch to `value`. */
    const moveCut = (sourceId: string, value: number) =>
        host.submittedRuns.applyLiveControl(
            sourceId,
            {
                bufferPath: 'song.sl',
                group: ['cut'],
                kind: 'slider',
                label: 'cut',
                value,
            },
            {},
            engine.applied,
            engine.cancelled,
        );
    const played = () =>
        host.submittedRuns.played(engine.applied, engine.cancelled)?.source;

    /**
     * A DSL_EXECUTE of `lines` on buffer `song`, with `meanwhile` done while
     * its patch compiles.
     */
    async function run(
        lines: string[],
        trigger?: QueuedTrigger,
        extra: Partial<DslExecuteRequest> = {},
        meanwhile: () => void = () => {},
    ) {
        const request: DslExecuteRequest = {
            source: lines.join('\n'),
            sourceId: 'song',
            trigger,
            ...extra,
        };
        const staged = runs.tryCommitStagedSessionPatch(request);
        if (staged) {
            return staged;
        }
        const started = runs.startSlotRun(request);
        const preparing = runs.prepareSlotRun(
            started,
            new AbortController().signal,
        );
        meanwhile();
        return runs.commitPreparedRun(started, await preparing);
    }
    return { compiledUris, engine, history, moveCut, played, run, runs };
}

describe('slot runs against the engine', () => {
    it('refuses a run with a broken slot, leaving what plays', async () => {
        const { engine, run } = harness();
        await run(['bass: $saw("c2")', 'lead: $sine("e4")']);
        const applied = engine.applied;

        await expect(run(['bass: $saw(', 'lead: $sine("g4")'])).rejects.toThrow(
            /unfinished/,
        );
        expect(engine.applied).toBe(applied);
    });

    it('answers a patch the engine graph check refuses with its errors and source lines', async () => {
        const { engine, run } = harness();

        const result = await run([
            'a: $sine("c4")',
            'b: $sine({ type: "cable", module: "ghost", port: "output" })',
        ]);

        expect(result.success).toBe(false);
        const [error] = result.errors![0].errors!;
        expect(error.message).toContain("Module 'ghost' not found");
        expect(result.sourceLocationMap![error.moduleId!].line).toBe(2);
        expect(engine.sent).toEqual([]);
        expect(engine.committed).toEqual([]);
    });

    it('submits on the main thread when another prepare took the staged patch', async () => {
        const { engine, run } = harness();
        engine.supersedePrepares = true;

        const result = await run(['bass: $saw("c2")']);

        expect(result.success).toBe(true);
        expect(engine.committed).toEqual([]);
        expect(engine.sent).toEqual([result.updateId]);
    });

    it.each([
        ['prepared off the main thread', false],
        ['submitted on it', true],
    ])(
        'plays a control moved while the patch compiled, %s',
        async (_case, supersedePrepares) => {
            const { engine, moveCut, played, run } = harness();
            engine.supersedePrepares = supersedePrepares;
            await run([sliderText('cut', 1), 'bass: $saw(cut)']);

            const next = [sliderText('cut', 1), 'bass: $sine(cut)'];
            await run(next, undefined, {}, () => moveCut('song', 3));

            expect(played()).toBe(
                [sliderText('cut', 3), 'bass: $sine(cut)'].join('\n'),
            );
        },
    );

    it('plays a run that switches buffers as it was sent', async () => {
        const { engine, moveCut, played, run } = harness();
        const lines = [sliderText('cut', 1), 'bass: $saw(cut)'];
        await run(lines);
        await run(lines, 'NextBar', { sourceId: 'other' });

        await run(lines, undefined, {}, () => {
            moveCut('song', 3);
            engine.landQueued();
        });

        expect(played()).toBe(lines.join('\n'));
    });

    it('leaves out a control moved in a patch that no longer plays', async () => {
        const { engine, moveCut, played, run } = harness();
        const lines = [sliderText('cut', 1), 'bass: $saw(cut)'];
        await run(lines);
        await run(lines, undefined, { sourceId: 'other' });
        await run(lines, 'NextBar');

        moveCut('song', 3);

        expect(played()).toBe(lines.join('\n'));
        engine.landQueued();
        expect(played()).toBe(lines.join('\n'));
    });

    it('commits a staged session patch when the run of its source arrives', async () => {
        const { engine, run, runs } = harness();
        const source = ['bass: $saw("c2")'];
        await runs.prepareSessionPatch(
            'song.sl',
            source.join('\n'),
            [],
            new AbortController().signal,
        );
        const staged = engine.staged;

        const result = await run(source);

        expect(result.success).toBe(true);
        expect(engine.committed).toEqual([staged]);
    });

    it('notes for the history the file of each run', async () => {
        const { history, run } = harness();
        const sent = await run(['bass: $saw("c2")'], undefined, {
            filePath: '/ws/song.sl',
        });
        await run(['bass: $saw("c3")']);

        expect(history.noteSubmitted.mock.calls).toEqual([
            [
                sent.updateId,
                {
                    filePath: '/ws/song.sl',
                    sourceId: 'song',
                },
            ],
            [
                expect.any(Number),
                {
                    filePath: undefined,
                    sourceId: 'song',
                },
            ],
        ]);
    });

    it('leaves a staged session patch of other text and runs the slow way', async () => {
        const { engine, run, runs } = harness();
        await runs.prepareSessionPatch(
            'song.sl',
            'bass: $saw("c2")',
            [],
            new AbortController().signal,
        );

        const result = await run(['bass: $saw("c3")']);

        expect(result.success).toBe(true);
        expect(engine.committed).toEqual([result.updateId]);
        expect(engine.staged).toBeNull();
    });

    it('drops a staged session patch once another update applies', async () => {
        const { engine, run, runs } = harness();
        const source = ['bass: $saw("c2")'];
        await runs.prepareSessionPatch(
            'song.sl',
            source.join('\n'),
            [],
            new AbortController().signal,
        );
        const staged = engine.staged;
        engine.applied = 99;

        const result = await run(source);

        expect(result.success).toBe(true);
        expect(engine.committed).not.toContain(staged);
    });

    it('discarding the session staging leaves a local prepared patch staged', () => {
        const { engine, runs } = harness();
        engine.staged = 42;

        runs.discardPreparedSessionPatch();

        expect(engine.staged).toBe(42);
    });

    it('compiles a shared untitled buffer with no file URI, staged or validated', async () => {
        const { compiledUris, runs } = harness();
        const source = 'bass: $saw("c2")';

        await runs.prepareSessionPatch(
            'untitled:1',
            source,
            [],
            new AbortController().signal,
        );
        await runs.validatePlaybackCandidate('untitled:1', source, source);
        await runs.validatePlaybackCandidate('song.sl', source, source);

        expect(new Set(compiledUris.slice(0, -1))).toEqual(
            new Set([undefined]),
        );
        expect(compiledUris.at(-1)).toBe(pathToFileURL('/ws/song.sl').href);
    });

    it('reports the tempo and time signature a validated patch works out', async () => {
        const { runs } = harness();
        const source = [
            'const bpm = 45',
            'const beats = [3, 8]',
            '$setTempo(bpm * 2)',
            '$setTimeSignature(beats[0], beats[1])',
            'bass: $saw("c2")',
        ].join('\n');
        const { transport } = await runs.validatePlaybackCandidate(
            'song.sl',
            source,
            source,
        );
        expect(transport).toEqual({ denominator: 8, numerator: 3, tempo: 90 });
    });

    it('names a line of the live buffer when the run it validates was made from it', async () => {
        const { runs } = harness();
        const made = 'const k = -3\nlead: $sine($hzToV(k))';
        await expect(
            runs.validatePlaybackCandidate(
                'song.sl',
                made,
                `// one\n// two\n${made}`,
            ),
        ).rejects.toThrow(/Frequency must be positive.*\(line 4\)$/);
    });
});
