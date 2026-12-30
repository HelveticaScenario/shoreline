import type { editor } from 'monaco-editor';
import { computeSetTempoEdit } from '@shoreline/lang';
import {
    activeSessionBufferPath,
    commitSessionControl,
    sendSessionLiveControl,
} from '../session/sessionBridge';
import { type EditGesture, gestureOn } from './editGesture';
import { setPlayingModuleParam } from './playingModuleParam';
import { getSlotRunState, syncCommittedControlIntent } from './slotRunState';
import { TAP_GAP_MS } from './tapTempo';

/** The code sets the tempo with something other than a plain number. */
const LOCKED_MESSAGE =
    "Tap tempo can't change this patch's tempo: $setTempo needs a plain number, such as $setTempo(120), on a line of its own.";

export interface TempoTarget {
    /** The buffer the editor shows. */
    activeBufferId: string | undefined;
    editor: editor.IStandaloneCodeEditor | null;
    /** The model of an open buffer, or null when it is closed. */
    modelOf: (bufferId: string) => editor.ITextModel | null;
    showError: (message: string) => void;
    /** Shows `bpm` in the header while no patch plays to take it. */
    showTempo: (bpm: number) => void;
}

/**
 * Sets the tempo of the patch that plays, live and in its `$setTempo(...)`,
 * or while none plays, in the code the editor shows. A run of taps is one undo
 * step.
 */
export class TempoChanges {
    private gesture: EditGesture | null = null;
    private timer: ReturnType<typeof setTimeout> | undefined;

    async change(bpm: number, target: TempoTarget): Promise<void> {
        const playing = getSlotRunState().bufferId;
        const bufferId = playing ?? target.activeBufferId;
        if (!bufferId) {
            return;
        }
        const bufferPath = activeSessionBufferPath(bufferId);
        const isSet =
            bufferPath === null
                ? this.changeSolo(bufferId, bpm, target)
                : await this.changeInSession(bufferId, bufferPath, bpm);
        if (!isSet) {
            target.showError(LOCKED_MESSAGE);
        } else if (playing === null) {
            target.showTempo(bpm);
        }
    }

    /** Ends the undo step that the taps so far are in. */
    end(): void {
        clearTimeout(this.timer);
        this.gesture?.end();
        this.gesture = null;
    }

    private changeSolo(
        bufferId: string,
        bpm: number,
        { editor, modelOf }: TempoTarget,
    ): boolean {
        const model = modelOf(bufferId);
        if (model) {
            const edit = computeSetTempoEdit(model.getValue(), bpm);
            if (!edit) {
                return false;
            }
            this.gesture = gestureOn(this.gesture, model, editor);
            this.gesture.write(edit);
            clearTimeout(this.timer);
            this.timer = setTimeout(() => this.end(), TAP_GAP_MS);
        }
        if (getSlotRunState().bufferId === bufferId) {
            void setPlayingModuleParam('ROOT_CLOCK', '_clock', [
                { op: 'set', path: ['tempo'], value: bpm },
            ]);
            syncCommittedControlIntent(bufferId, {
                bufferPath: bufferId,
                kind: 'tempo',
                value: bpm,
            });
        }
        return true;
    }

    /** The host writes the code and moves the clock that every peer plays by. */
    private async changeInSession(
        bufferId: string,
        bufferPath: string,
        bpm: number,
    ): Promise<boolean> {
        // The buffer may have joined the session under a solo run of taps.
        this.end();
        const intent = { bufferPath, kind: 'tempo', value: bpm } as const;
        const { applied, reason } = await commitSessionControl(intent);
        if (!applied && reason !== 'no-change') {
            return false;
        }
        syncCommittedControlIntent(bufferId, intent);
        sendSessionLiveControl(intent);
        return true;
    }
}
