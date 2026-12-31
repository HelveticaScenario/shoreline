import type { editor } from 'monaco-editor';
import { computeSetTempoEdit } from '@shoreline/lang';
import { isPatchPath } from '../../shared/patchFiles';
import {
    activeSessionBufferPath,
    commitSessionControl,
} from '../session/sessionBridge';
import { isUntitledId } from './buffers';
import { type EditGesture, gestureOn } from './editGesture';
import { setPlayingModuleParam } from './playingModuleParam';
import {
    getSlotRunState,
    syncCommittedControlIntent,
    whenSentRunPlays,
} from './slotRunState';
import { TAP_GAP_MS } from './tapTempo';

/** The code sets the tempo with something other than a plain number, or is too
 *  unfinished to add a line to. */
const REFUSED_MESSAGE =
    "Couldn't write the tempo in the code. A $setTempo needs a plain number, such as $setTempo(120), on a line of its own. A patch without one needs its last line finished first.";
const UNREACHABLE_MESSAGE =
    "Couldn't reach the host to change the tempo. Try again once you're connected.";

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
        const { bufferId: playing, sourceId } = getSlotRunState();
        if (playing === null && sourceId !== null) {
            // The untitled buffer of what plays has closed.
            changeClock(bpm);
            return;
        }
        const bufferId = playing ?? target.activeBufferId;
        if (
            !bufferId ||
            (playing === null &&
                !isUntitledId(bufferId) &&
                !isPatchPath(bufferId))
        ) {
            return;
        }
        const bufferPath = activeSessionBufferPath(bufferId);
        const error =
            bufferPath === null
                ? this.changeSolo(bufferId, bpm, target)
                : await this.changeInSession(bufferPath, bpm);
        if (error !== null) {
            target.showError(error);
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

    /** Returns what to tell the user when the tempo cannot change, or null. */
    private changeSolo(
        bufferId: string,
        bpm: number,
        { editor, modelOf }: TempoTarget,
    ): string | null {
        const model = modelOf(bufferId);
        if (model) {
            const edit = computeSetTempoEdit(model.getValue(), bpm);
            if (!edit) {
                return REFUSED_MESSAGE;
            }
            this.gesture = gestureOn(this.gesture, model, editor);
            this.gesture.write(edit);
            this.gesture.land();
            clearTimeout(this.timer);
            this.timer = setTimeout(() => this.end(), TAP_GAP_MS);
        }
        if (getSlotRunState().bufferId === bufferId) {
            changeClock(bpm);
        } else {
            // It was sent with the tempo from before.
            whenSentRunPlays(bufferId, () => changeClock(bpm));
        }
        return null;
    }

    /**
     * The host writes the code, moves the clock that every peer plays by, and
     * tells each peer, this one too. Returns as `changeSolo` does.
     */
    private async changeInSession(
        bufferPath: string,
        bpm: number,
    ): Promise<string | null> {
        // The buffer may have joined the session under a solo run of taps.
        this.end();
        const { applied, reason } = await commitSessionControl({
            bufferPath,
            kind: 'tempo',
            value: bpm,
        });
        if (applied || reason === 'no-change') {
            return null;
        }
        return reason === 'unreachable' ? UNREACHABLE_MESSAGE : REFUSED_MESSAGE;
    }
}

/** Plays the running patch at `bpm`, and has its record of what plays say so. */
function changeClock(bpm: number): void {
    void setPlayingModuleParam('ROOT_CLOCK', '_clock', [
        { op: 'set', path: ['tempo'], value: bpm },
    ]);
    const { bufferId } = getSlotRunState();
    if (bufferId !== null) {
        syncCommittedControlIntent(bufferId, {
            bufferPath: bufferId,
            kind: 'tempo',
            value: bpm,
        });
    }
}
