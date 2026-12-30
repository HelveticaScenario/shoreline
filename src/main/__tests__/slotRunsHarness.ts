import type {
    PatchGraph,
    PatchMixerSpec,
    QueuedTrigger,
    Synthesizer,
    VideoMixState,
} from '@modular/core';
import { vi } from 'vitest';
import { transpile } from '../../lsp/__tests__/tscCompiler';
import type { DslExecuteRequest } from '../../shared/ipcTypes';
import { AppliedPatchState } from '../appliedPatchState';
import { withMixerState } from '../executeResult';
import { createSlotRuns } from '../slotRuns';
import type { SlotRunHost } from '../slotRunHost';
import { PlayedRuns } from '../playedRuns';
import { SubmittedRuns } from '../submittedRuns';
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
    getModuleParams = (_ids: string[]): Record<string, unknown> => ({});
    getWavCacheSnapshot = () => [];
    setWavWorkspace = () => {};
    /** Each sample asked for, in order; loading one takes until `loadSamples`. */
    preloads: string[] = [];
    private readonly loads = Promise.withResolvers<void>();
    loadSamples = () => this.loads.resolve();
    preloadWav(path: string) {
        this.preloads.push(path);
        return this.loads.promise;
    }
    mixerGates = (_updateId: number): Record<string, boolean> | null => null;
    mixerSpec = (_updateId: number): PatchMixerSpec | null => null;
    videoMix = (_updateId: number): VideoMixState | null => null;
}

/** Slot runs of the workspace `/ws` against a fake engine. */
export function slotRunsHarness() {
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
    const submittedRuns = new SubmittedRuns();
    const playedRuns = new PlayedRuns(
        submittedRuns,
        engine as unknown as Pick<Synthesizer, 'getTransportState'>,
    );
    /** The text of each run heard to play, in order. */
    const heard: (string | undefined)[] = [];
    playedRuns.watchPlayed((now) => heard.push(now?.source));
    const host = {
        activeWorkspaceRoot: () => '/ws',
        appliedPatch: new AppliedPatchState(),
        buildExecutionOptions: () => ({ sampleRate: 48_000 }),
        history,
        lspSupervisor,
        maxBaselineRetries: 2,
        playedRuns,
        remapOptions: {},
        submittedRuns,
        synth: engine,
        videoTapSlots: new VideoTapSlots(),
    } as unknown as SlotRunHost;
    const runs = createSlotRuns(host);

    /** Moves slider `cut` of buffer `sourceId`'s patch to `value` at `madeAt`. */
    const moveCut = (sourceId: string, value: number, madeAt = Date.now()) =>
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
            madeAt,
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
            return withMixerState(engine, staged);
        }
        const started = runs.startSlotRun(request);
        const preparing = runs.prepareSlotRun(
            started,
            new AbortController().signal,
        );
        meanwhile();
        return withMixerState(
            engine,
            runs.commitPreparedRun(started, await preparing),
        );
    }
    return {
        compiledUris,
        engine,
        heard,
        history,
        moveCut,
        played,
        run,
        runs,
    };
}
