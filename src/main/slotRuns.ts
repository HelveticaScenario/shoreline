import { createPlaybackCandidateValidator } from './playbackCandidateValidation';
import { createSessionPatchStaging } from './sessionPatchStaging';
import { createSlotRunCommit } from './slotRunCommit';
import { createSlotRunExecution } from './slotRunExecution';
import type { SlotRunHost } from './slotRunHost';

/** The slot-run entry points the app wires to IPC and the session manager. */
export function createSlotRuns(host: SlotRunHost) {
    const execution = createSlotRunExecution(host);
    return {
        ...createSlotRunCommit(host, execution),
        ...createSessionPatchStaging(host, execution),
        prewarmAsset: execution.prewarmAsset,
        validatePlaybackCandidate: createPlaybackCandidateValidator(
            host,
            execution,
        ),
    };
}
