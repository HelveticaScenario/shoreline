import type { Synthesizer } from '@modular/core';
import type { AppliedPatchState } from './appliedPatchState';
import type { CommittedSlots } from './committedSlots';
import type { DSLExecutionOptions } from './dsl/executor';
import type { HistoryRecorder } from './history/historyRecorder';
import type { LspSupervisor } from './languageService/supervisor';
import type { PlayedRuns } from './playedRuns';
import type { ReconcileOptions } from './patchSimilarityRemap';
import type { VideoTapSlots } from './videoTapSlots';

/** The engine-facing execution options every slot run passes through. */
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

/** The app state a slot run reads and the engine it submits to. */
export interface SlotRunHost {
    activeWorkspaceRoot: () => string | null;
    appliedPatch: AppliedPatchState;
    buildExecutionOptions: () => SlotRunExecutionOptions;
    committedSlots: CommittedSlots;
    history: Pick<HistoryRecorder, 'noteSubmitted'>;
    lspSupervisor: LspSupervisor;
    /** Rebuilds of a patch update whose baseline went stale while it was prepared. */
    maxBaselineRetries: number;
    playedRuns: Pick<PlayedRuns, 'submitted'>;
    remapOptions: ReconcileOptions;
    synth: Synthesizer;
    videoTapSlots: VideoTapSlots;
}
