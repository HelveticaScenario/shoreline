import type { PatchCommit, PatchGraph, QueuedTrigger } from '@modular/core';
import { describe, expect, it, vi } from 'vitest';
import { transpile } from '../../lsp/__tests__/tscCompiler';
import type { DslExecuteRequest } from '../../shared/ipcTypes';
import type { SessionPlaybackCommand } from '../../shared/sessionTypes';
import { AuditionReturns } from '../audition/auditionReturns';
import { planningRegistry } from '../committedSlots';
import { SlotRegistry } from '../dsl/slotRegistry';
import { SessionCommits } from '../sessionCommits';
import { createSlotRuns } from '../slotRuns';
import type { SlotRunHost } from '../slotRunHost';
import { UpdateLedger } from '../updateLedger';
import { VideoTapSlots } from '../videoTapSlots';
import { wholeOutcomes } from './updateLedgerFixture';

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
            lastLandedUpdateId: this.applied,
            lastCancelledUpdateId: this.cancelled,
            linkEnabled: false,
        };
    }
    async preparePatchAsync(_patch: PatchGraph, _stamp: number) {
        const updateId = this.nextId++;
        this.staged = this.supersedePrepares ? this.nextId++ : updateId;
        return { errors: [], updateId };
    }
    commitPreparedPatch(
        updateId: number,
        trigger?: QueuedTrigger,
    ): PatchCommit | null {
        if (this.staged !== updateId) {
            return null;
        }
        this.staged = null;
        this.committed.push(updateId);
        this.apply(updateId, trigger);
        return this.commitOf(trigger);
    }
    private commitOf(trigger?: QueuedTrigger): PatchCommit {
        return {
            queued: trigger === 'NextBar',
            route: 'whole',
            slots: [],
            trigger: trigger ?? 'Immediate',
        };
    }
    updateOutcomes(ids: number[]) {
        return wholeOutcomes(this).updateOutcomes(ids);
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
        return { commit: this.commitOf(trigger), errors: [], updateId };
    }
    /** A queued update waits for `applyQueued` or `cancelQueued`. */
    queued: number | null = null;
    private apply(updateId: number, trigger?: QueuedTrigger) {
        if (trigger === 'NextBar') {
            this.queued = updateId;
        } else {
            this.applied = updateId;
        }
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
    const ledger = new UpdateLedger(engine);
    const returns = new AuditionReturns(ledger);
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
    const sessionCommits = new SessionCommits();
    const history = { noteSubmitted: vi.fn() };
    const host = {
        activeWorkspaceRoot: () => '/ws',
        buildExecutionOptions: () => ({ sampleRate: 48_000 }),
        history,
        ledger,
        lspSupervisor,
        maxBaselineRetries: 2,
        remapOptions: {},
        returns,
        sessionCommits,
        synth: engine,
        videoTapSlots: new VideoTapSlots(),
    } as unknown as SlotRunHost;
    const runs = createSlotRuns(host);

    /** A DSL_EXECUTE of `lines` on buffer `song`. */
    async function run(
        lines: string[],
        trigger?: QueuedTrigger,
        extra: Partial<DslExecuteRequest> = {},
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
        const prepared = await runs.prepareSlotRun(
            request,
            planningRegistry(ledger, request, returns),
            0,
            new AbortController().signal,
        );
        return runs.commitPreparedSlotSubprogram(request, 0, prepared);
    }
    return { compiledUris, engine, history, run, runs, sessionCommits };
}

const INTRO = { label: 'intro', nodeId: 'n1' };

const sawFreq = (patch: unknown, id: string) =>
    (
        (patch as PatchGraph).modules.find((m) => m.id === id)!.params as {
            freq: unknown;
        }
    ).freq;

describe('slot runs against the engine', () => {
    it('holds a broken slot at what plays, never at a cancelled queued update', async () => {
        const { engine, run } = harness();
        const v1 = await run(['bass: $saw("c2")', 'lead: $sine("e4")']);
        await run(['bass: $saw("c3")', 'lead: $sine("e4")'], 'NextBar');
        engine.cancelQueued();

        const v3 = await run(['bass: $saw(', 'lead: $sine("g4")']);

        expect(v3.success).toBe(true);
        expect(v3.slotDiff?.staleSlots).toEqual(['track:bass']);
        expect(sawFreq(v3.appliedPatch, 'bass/$saw-1')).toEqual(
            sawFreq(v1.appliedPatch, 'bass/$saw-1'),
        );
    });

    it('refuses an audition with a slot that fails, rather than holding it at the buffer', async () => {
        const { run } = harness();
        await run(['bass: $saw("c2")', 'lead: $sine("e4")']);

        await expect(
            run(['bass: $saw(', 'lead: $sine("g4")'], undefined, {
                audition: INTRO,
            }),
        ).rejects.toThrow();
    });

    it('holds a broken buffer slot at no node’s text after auditions that began with nothing playing', async () => {
        const { run } = harness();
        await run(['bass: $saw("c3")', 'lead: $sine("g4")'], undefined, {
            audition: INTRO,
        });
        await run(['bass: $saw("c4")', 'lead: $sine("a4")'], undefined, {
            audition: { label: 'drop', nodeId: 'n2' },
        });

        const buffer = await run(['bass: $saw(', 'lead: $sine("e4")']);

        expect(buffer.success).toBe(true);
        expect(
            (buffer.appliedPatch as PatchGraph).modules.some((m) =>
                m.id.startsWith('bass/'),
            ),
        ).toBe(false);
    });

    it('submits on the main thread when another prepare took the staged patch', async () => {
        const { engine, run } = harness();
        engine.supersedePrepares = true;

        const result = await run(['bass: $saw("c2")']);

        expect(result.success).toBe(true);
        expect(engine.committed).toEqual([]);
        expect(engine.sent).toEqual([result.updateId]);
        expect(result.slotDiff?.addedSlots).toEqual(['track:bass']);
    });

    it('commits a staged session patch when the run of its source arrives', async () => {
        const { engine, run, runs } = harness();
        const source = ['bass: $saw("c2")'];
        await runs.prepareSessionPatch(
            'song.sl',
            source.join('\n'),
            new AbortController().signal,
        );
        const staged = engine.staged;

        const result = await run(source);

        expect(result.success).toBe(true);
        expect(engine.committed).toEqual([staged]);
    });

    it('stages the next session patch only once the run before it commits', async () => {
        const { engine, run, runs, sessionCommits } = harness();
        const first = 'bass: $saw("c2")';
        await runs.prepareSessionPatch(
            'song.sl',
            first,
            new AbortController().signal,
        );
        const firstStaged = engine.staged;
        sessionCommits.forwarded({
            kind: 'run',
            seq: 1,
            source: first,
        } as SessionPlaybackCommand);

        const next = runs.prepareSessionPatch(
            'song.sl',
            'bass: $saw("c3")',
            new AbortController().signal,
        );
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(engine.staged).toBe(firstStaged);

        await sessionCommits.commit(1, () => run([first]));
        await next;
        expect(engine.committed).toEqual([firstStaged]);
        expect(engine.staged).not.toBeNull();
        expect(engine.staged).not.toBe(firstStaged);
    });

    it('notes for the history the file, the sender and the buffer text of each session run', async () => {
        const { history, run, sessionCommits } = harness();
        sessionCommits.forwarded({
            kind: 'run',
            senderId: 'ana',
            seq: 4,
        } as SessionPlaybackCommand);

        const result = await sessionCommits.commit(4, () =>
            run(['bass: $saw("c2")'], undefined, {
                editorSource: '// mine\nbass: $saw("c2")\n',
                filePath: '/ws/song.sl',
                sessionSeq: 4,
            }),
        );
        await run(['bass: $saw("c3")']);

        expect(history.noteSubmitted.mock.calls).toEqual([
            [
                result.updateId,
                {
                    bufferText: '// mine\nbass: $saw("c2")\n',
                    filePath: '/ws/song.sl',
                    senderId: 'ana',
                    sourceId: 'song',
                },
            ],
            [
                expect.any(Number),
                {
                    bufferText: 'bass: $saw("c3")',
                    filePath: undefined,
                    senderId: undefined,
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
            new AbortController().signal,
        );
        await runs.validatePlaybackCandidate(
            'untitled:1',
            source,
            new SlotRegistry(),
        );
        await runs.validatePlaybackCandidate(
            'song.sl',
            source,
            new SlotRegistry(),
        );

        expect(new Set(compiledUris.slice(0, -1))).toEqual(
            new Set([undefined]),
        );
        expect(compiledUris.at(-1)).toBe('file:///ws/song.sl');
    });
});
