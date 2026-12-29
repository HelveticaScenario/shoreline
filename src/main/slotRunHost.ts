import type { Synthesizer } from '@modular/core';
import type { AppliedPatchState } from './appliedPatchState';
import type { DSLExecutionOptions } from './dsl/executor';
import type { HistoryRecorder } from './history/historyRecorder';
import type { LspSupervisor } from './languageService/supervisor';
import type { PlayedRuns } from './playedRuns';
import type { ReconcileOptions } from './patchSimilarityRemap';
import type { SubmittedRuns } from './submittedRuns';
import type { VideoTapSlots } from './videoTapSlots';

/** The engine-facing execution options every run passes through. */
export type SlotRunExecutionOptions = Required<
    Pick<
        DSLExecutionOptions,
        | 'inputChannels'
        | 'loadDrawing'
        | 'loadMediaAudio'
        | 'loadSyx'
        | 'loadWav'
        | 'mediaExists'
        | 'sampleRate'
        | 'workspaceRoot'
    >
>;

/** The app state a run reads and the engine it submits to. */
export interface SlotRunHost {
    activeWorkspaceRoot: () => string | null;
    appliedPatch: AppliedPatchState;
    buildExecutionOptions: () => SlotRunExecutionOptions;
    history: Pick<HistoryRecorder, 'noteSubmitted'>;
    lspSupervisor: LspSupervisor;
    /** Rebuilds of a patch update whose baseline went stale while it was prepared. */
    maxBaselineRetries: number;
    playedRuns: Pick<PlayedRuns, 'check' | 'submitted'>;
    remapOptions: ReconcileOptions;
    submittedRuns: SubmittedRuns;
    synth: Synthesizer;
    videoTapSlots: VideoTapSlots;
}
