import { pathToFileURL } from 'node:url';
import type { PatchGraph, QueuedTrigger } from '@modular/core';
import { describe, expect, it, vi } from 'vitest';
import { transpile } from '../../lsp/__tests__/tscCompiler';
import type { DslExecuteRequest } from '../../shared/ipcTypes';
import { AppliedPatchState } from '../appliedPatchState';
import { SlotRegistry } from '../dsl/slotRegistry';
import { CommittedSlots } from '../committedSlots';
import { createSlotRuns } from '../slotRuns';
import type { SlotRunHost } from '../slotRunHost';
import { VideoTapSlots } from '../videoTapSlots';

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
    const committedSlots = new CommittedSlots();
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
    const host = {
        activeWorkspaceRoot: () => '/ws',
        appliedPatch: new AppliedPatchState(),
        buildExecutionOptions: () => ({ sampleRate: 48_000 }),
        committedSlots,
        lspSupervisor,
        maxBaselineRetries: 2,
        remapOptions: {},
        synth: engine,
        videoTapSlots: new VideoTapSlots(),
    } as unknown as SlotRunHost;
    const runs = createSlotRuns(host);

    /** A DSL_EXECUTE of `lines` on buffer `song`. */
    async function run(
        lines: string[],
        trigger?: QueuedTrigger,
        editor: Pick<
            DslExecuteRequest,
            'editorSource' | 'uri' | 'version'
        > = {},
    ) {
        const request: DslExecuteRequest = {
            ...editor,
            source: lines.join('\n'),
            sourceId: 'song',
            trigger,
        };
        const staged = runs.tryCommitStagedSessionPatch(request);
        if (staged) {
            return staged;
        }
        const prepared = await runs.prepareSlotRun(
            request,
            committedSlots.registryFor('song', engine.cancelled),
            0,
            new AbortController().signal,
        );
        return runs.commitPreparedSlotSubprogram(request, 0, prepared);
    }
    return { compiledUris, engine, lspSupervisor, run, runs };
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
        expect(result.slotDiff?.addedSlots).toEqual(['track:bass']);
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

    it.each(['staged ahead of its bar', 'not staged'])(
        'places what a session patch %s plays in the text the editor shows',
        async (how) => {
            const { engine, lspSupervisor, run, runs } = harness();
            const played = [
                "const root = 'c2'",
                'bass: $saw($cycle($(`${root} e2`)))',
                "lead: $sine($cycle($('0 1 4')))",
            ];
            // A peer formatted the patch and is typing in a track of theirs.
            const editorSource = [
                '// ours',
                "const root = 'c2'",
                'pad: $noise("white")',
                'bass: $saw(',
                '  $cycle($(`${root} e2`)),',
                ')',
                "lead: $sine($cycle($('0 1 4')))",
            ].join('\n');
            if (how !== 'not staged') {
                await runs.prepareSessionPatch(
                    'song.sl',
                    played.join('\n'),
                    [],
                    new AbortController().signal,
                );
            }
            const { staged } = engine;

            const { stepLocations } = await run(played, undefined, {
                editorSource,
                uri: 'file:///song.sl',
                version: 3,
            });

            if (staged !== null) {
                expect(engine.committed).toEqual([staged]);
            }
            const { interpolations, literals, source } = stepLocations!;
            expect(source).toBe(editorSource);
            const read = ({ end, start }: { end: number; start: number }) =>
                editorSource.slice(start, end);
            const patterns = Object.values(literals).flatMap(({ pattern }) =>
                pattern ? [read(pattern)] : [],
            );
            expect(patterns.toSorted()).toEqual(["'0 1 4'", '`${root} e2`']);
            expect(
                Object.entries(interpolations).map(([span, parts]) => {
                    const [start, end] = span.split(':').map(Number);
                    return [
                        read({ end, start }),
                        parts.map((p) => read(p.constLiteralSpan)),
                    ];
                }),
            ).toEqual([['`${root} e2`', ["'c2'"]]]);
            const [records] =
                lspSupervisor.updateRunRecords.mock.lastCall ?? [];
            expect(
                records.outputs.map(({ callAnchor }: { callAnchor: number }) =>
                    editorSource.slice(callAnchor, callAnchor + 5),
                ),
            ).toEqual(['$saw(', '$sine']);
        },
    );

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
        expect(compiledUris.at(-1)).toBe(pathToFileURL('/ws/song.sl').href);
    });

    it('reports the tempo and time signature a validated patch works out', async () => {
        const { runs } = harness();
        const { transport } = await runs.validatePlaybackCandidate(
            'song.sl',
            [
                'const bpm = 45',
                'const beats = [3, 8]',
                '$setTempo(bpm * 2)',
                '$setTimeSignature(beats[0], beats[1])',
                'bass: $saw("c2")',
            ].join('\n'),
            new SlotRegistry(),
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
                new SlotRegistry(),
                undefined,
                `// one\n// two\n${made}`,
            ),
        ).rejects.toThrow(/Frequency must be positive.*\(line 4\)$/);
    });
});
