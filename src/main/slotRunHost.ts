import type { Synthesizer } from '@modular/core';
import type { AuditionReturns } from './audition/auditionReturns';
import type { DSLExecutionOptions } from './dsl/executor';
import type { HistoryRecorder } from './history/historyRecorder';
import type { LspSupervisor } from './languageService/supervisor';
import type { ReconcileOptions } from './patchSimilarityRemap';
import type { SessionCommits } from './sessionCommits';
import type { UpdateLedger } from './updateLedger';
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
    buildExecutionOptions: () => SlotRunExecutionOptions;
    history: Pick<HistoryRecorder, 'noteSubmitted'>;
    ledger: UpdateLedger;
    lspSupervisor: LspSupervisor;
    /** Rebuilds of a patch update whose baseline went stale while it was prepared. */
    maxBaselineRetries: number;
    remapOptions: ReconcileOptions;
    returns: Pick<AuditionReturns, 'noteSubmitted' | 'returnPoint'>;
    sessionCommits: SessionCommits;
    synth: Synthesizer;
    videoTapSlots: VideoTapSlots;
}
