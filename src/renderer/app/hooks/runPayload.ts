import type { AuditionMark } from '../../../shared/auditionTypes';
import type { DSLExecuteResult } from '../../../shared/ipcTypes';
import type { SlotStatusEntry } from '../../../shared/dsl/slotTypes';
import type { AuditionPlay } from '../../audition/auditionState';
import { auditionUi } from '../../audition/auditionUi';
import type { EqPanelController } from '../../eq/eqPanelController';
import type { KeyframesPanelController } from '../../keyframes/keyframesPanelController';
import { getActiveEditor } from '../../keybindings/dispatch';
import { type PatchUi, buildPatchUi } from '../patchUi';
import type { SlotRunPayload } from '../slotRunState';
import { modelMatchesBuffer } from './runEditorModel';
import { slotRunOutcome } from './slotRunOutcome';

/** What a run waiting on the audio thread shows once it plays. */
export interface QueuedRunUi {
    /** The node it auditions, or the buffer. */
    play: AuditionPlay;
    ui: PatchUi;
    clickMark: number;
    /** The slot run state it records; null for an audition, which describes
     *  none of the buffer's slots. */
    slotRun: SlotRunPayload | null;
    failure: string | null;
}

/** A successful run as `executeLocal` sent it. */
export interface RunPayloadParams {
    bufferId: string;
    sourceId: string | null;
    code: string;
    editorSource?: string;
    audition?: AuditionMark;
    sessionStaleSlots?: readonly string[];
    sessionHoleSlots?: readonly string[];
    sessionSlotStatuses?: readonly SlotStatusEntry[];
}

/**
 * What successful run `result` shows once it plays, built now against the
 * editor showing its buffer. An audition shows nothing of its own.
 */
export function runPayload(
    result: DSLExecuteResult,
    params: RunPayloadParams,
    panels: {
        eqController: EqPanelController;
        keyframesController: KeyframesPanelController;
    },
    clickMark: number,
): QueuedRunUi {
    const { audition, bufferId, sourceId } = params;
    if (audition) {
        // An audition that plays plays its node whole, so it has no slot
        // failure to show.
        return {
            clickMark,
            failure: null,
            play: audition,
            slotRun: null,
            ui: auditionUi(bufferId, sourceId),
        };
    }
    const { failure, slotRun } = slotRunOutcome(result, params);
    // Read at call time, so a run started as the editor mounts still
    // decorates it, while never attaching decorations to a different tab.
    const editorNow = getActiveEditor();
    const matchingEditor = modelMatchesBuffer(editorNow?.getModel(), bufferId)
        ? editorNow
        : null;
    const ui = buildPatchUi(
        result,
        matchingEditor,
        panels.eqController,
        panels.keyframesController,
        bufferId,
        sourceId,
    );
    return { clickMark, failure, play: 'buffer', slotRun, ui };
}
