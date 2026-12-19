import type { Synthesizer } from '@modular/core';
import type { DslExecuteRequest, DSLExecuteResult } from '../shared/ipcTypes';
import type { AppliedPatchState } from './appliedPatchState';
import type { DSLExecutionOptions, DSLExecutionResult } from './dsl/executor';
import type { LspSupervisor } from './languageService/supervisor';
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
    lspSupervisor: LspSupervisor;
    /** Rebuilds of a patch update whose baseline went stale while it was prepared. */
    maxBaselineRetries: number;
    remapOptions: ReconcileOptions;
    /** Reconciles and submits a run's patch on the main thread. */
    submitExecution: (
        request: DslExecuteRequest,
        stamp: number,
        run: DSLExecutionResult,
    ) => DSLExecuteResult;
    synth: Synthesizer;
    videoTapSlots: VideoTapSlots;
}
