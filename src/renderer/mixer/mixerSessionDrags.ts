import type { CodeStyle } from '@shoreline/lang';
import { syncCommittedControlIntent } from '../app/slotRunState';
import type { MixerControlAction } from '../../shared/sessionTypes';
import {
    isInMultiplayerSession,
    sendSessionLiveControl,
} from '../session/sessionBridge';
import {
    finishSessionControlDrag,
    setSessionControlLock,
} from '../session/sessionControlDrag';
import {
    resyncSessionModel,
    syncLocalPreviewToYjs,
} from '../session/sessionEditorBinding';
import { mixerControlLockId } from '../../shared/controlLockIds';
import { markLocalControlsDiverged } from '../session/sessionBridge';
import type { ControlEdit, MakeTrackEdit } from './mixerSourceEdits';

/** Minimum interval between live best-effort mixer updates streamed to peers (~30 Hz). */
const LIVE_MIXER_THROTTLE_MS = 33;

interface MixerSessionDrag {
    bufferPath: string;
    controlId: string;
    hadPreview: boolean;
    lastSentAt: number;
    main: boolean | undefined;
    pendingAction: MixerControlAction | null;
    timer: ReturnType<typeof setTimeout> | null;
    trackKey: string;
}

export const dragKey = (key: string, control: string) => `${key}:${control}`;

/** What the session drags need from the mixer's source edits. */
export interface MixerSessionHost {
    /** Whether track `key` feeds the main output. */
    mainOf(key: string): boolean | undefined;
    /** Show `makeEdit` for track `key` as a preview in `target`'s model. */
    preview(key: string, makeEdit: MakeTrackEdit, target: string): boolean;
    /** Record `action` as the committed control intent of track `key`'s buffer. */
    syncIntent(
        key: string,
        action: MixerControlAction,
        main: boolean | undefined,
        bufferPath?: string,
    ): void;
    /** The Host applied an action that takes the value out of track `key`'s code. */
    dropTrack(key: string): void;
}

/** Record a mixer action on track `trackKey` as the committed control intent of `bufferId`. */
export function syncMixerIntent(
    bufferId: string | null,
    bufferPath: string,
    action: MixerControlAction,
    main: boolean | undefined,
    trackKey: string,
    style: CodeStyle | null,
): void {
    syncCommittedControlIntent(
        bufferId,
        { action, bufferPath, kind: 'mixer', main, trackKey },
        style ?? undefined,
    );
}

/** End a session mixer drag at `action`, landing its preview or committing through the Host. */
function finishMixerDrag({
    action,
    bufferPath,
    liveAudioChanged,
    main,
    onDropsTrack,
    previewed,
    trackKey,
}: {
    action: MixerControlAction;
    bufferPath: string;
    liveAudioChanged: boolean;
    main: boolean | undefined;
    onDropsTrack: () => void;
    previewed: boolean;
    trackKey: string;
}): void {
    finishSessionControlDrag({
        bufferPath,
        intent: {
            action,
            bufferPath,
            codeOnly: !liveAudioChanged || undefined,
            kind: 'mixer',
            main,
            trackKey,
        },
        liveEnd: liveAudioChanged
            ? {
                  action,
                  bufferPath,
                  kind: 'mixer',
                  live: false,
                  main,
                  trackKey,
              }
            : undefined,
        onApplied: (res) => {
            if (res.dropsTrack) {
                onDropsTrack();
            }
        },
        previewed,
    });
}

function sendLive(state: MixerSessionDrag, action: MixerControlAction) {
    sendSessionLiveControl({
        action,
        bufferPath: state.bufferPath,
        kind: 'mixer',
        live: true,
        main: state.main,
        trackKey: state.trackKey,
    });
}

/** Active session locks and live throttle timers per dragged mixer control, keyed `<meterKey>:<control>`. */
export class MixerSessionDrags {
    private readonly drags = new Map<string, MixerSessionDrag>();

    constructor(private readonly host: MixerSessionHost) {}

    /** Acquire or release the lock on track `key`'s `control`; acquiring needs a session buffer. */
    setLock(
        bufferPath: string | null,
        key: string,
        control: string,
        locked: boolean,
    ): void {
        const id = dragKey(key, control);
        if (!locked) {
            this.unlock(id);
        } else if (bufferPath) {
            this.lock(id, {
                bufferPath,
                controlId: mixerControlLockId(key, control),
                main: this.host.mainOf(key),
                trackKey: key,
            });
        }
    }

    /** Release a drag another peer's lock took over, dropping its preview from the model. */
    cancel(key: string, control: string): void {
        const released = this.unlock(dragKey(key, control));
        if (released?.hadPreview) {
            resyncSessionModel(released.bufferPath);
        }
    }

    /** A step of a session drag on track `key`'s `control`. */
    drag(
        bufferPath: string,
        key: string,
        control: string,
        edit: ControlEdit,
        liveAudioChanged: boolean,
    ): void {
        const main = this.host.mainOf(key);
        const previewed = this.host.preview(key, edit.makeEdit, bufferPath);
        if (liveAudioChanged) {
            markLocalControlsDiverged();
            if (edit.semanticAction) {
                this.host.syncIntent(
                    key,
                    edit.semanticAction,
                    main,
                    bufferPath,
                );
            }
        }
        if (edit.semanticAction) {
            this.setLock(bufferPath, key, control, true);
            this.step(
                dragKey(key, control),
                previewed,
                main,
                liveAudioChanged ? edit.semanticAction : null,
            );
        }
    }

    /** End a session drag on track `key`'s `control` at `edit`'s value. */
    release(
        bufferPath: string,
        key: string,
        control: string,
        edit: ControlEdit,
        liveAudioChanged: boolean,
    ): void {
        const main = this.host.mainOf(key);
        const hadPreview = this.stopTimer(dragKey(key, control));
        const previewed =
            this.host.preview(key, edit.makeEdit, bufferPath) || hadPreview;
        if (edit.semanticAction) {
            if (liveAudioChanged) {
                this.host.syncIntent(
                    key,
                    edit.semanticAction,
                    main,
                    bufferPath,
                );
            }
            finishMixerDrag({
                action: edit.semanticAction,
                bufferPath,
                liveAudioChanged,
                main,
                onDropsTrack: () => this.host.dropTrack(key),
                previewed,
                trackKey: key,
            });
        }
        this.setLock(bufferPath, key, control, false);
    }

    /** Hold the lock on control `id` unless this user already holds it. */
    private lock(
        id: string,
        {
            bufferPath,
            controlId,
            main,
            trackKey,
        }: Pick<
            MixerSessionDrag,
            'bufferPath' | 'controlId' | 'main' | 'trackKey'
        >,
    ): void {
        if (this.drags.has(id)) {
            return;
        }
        this.drags.set(id, {
            bufferPath,
            controlId,
            hadPreview: false,
            lastSentAt: 0,
            main,
            pendingAction: null,
            timer: null,
            trackKey,
        });
        setSessionControlLock(bufferPath, controlId, true);
    }

    /** Release control `id`'s lock and drop its pending live value; returns the released drag. */
    private unlock(
        id: string,
    ): { bufferPath: string; hadPreview: boolean } | null {
        const existing = this.drags.get(id);
        if (!existing) {
            return null;
        }
        this.stopTimer(id);
        this.drags.delete(id);
        setSessionControlLock(existing.bufferPath, existing.controlId, false);
        return existing;
    }

    /** Cancel control `id`'s pending live value; returns whether its model holds a preview. */
    private stopTimer(id: string): boolean {
        const state = this.drags.get(id);
        if (!state) {
            return false;
        }
        if (state.timer !== null) {
            clearTimeout(state.timer);
            state.timer = null;
        }
        state.pendingAction = null;
        return state.hadPreview;
    }

    /** A drag step on control `id`: note its preview and stream `action` to peers, throttled. */
    private step(
        id: string,
        previewed: boolean,
        main: boolean | undefined,
        action: MixerControlAction | null,
    ): void {
        const state = this.drags.get(id);
        if (!state) {
            return;
        }
        if (previewed) {
            state.hadPreview = true;
        }
        state.main = main;
        if (action === null) {
            return;
        }
        const now = Date.now();
        const elapsed = now - state.lastSentAt;
        if (elapsed >= LIVE_MIXER_THROTTLE_MS && state.timer === null) {
            state.lastSentAt = now;
            state.pendingAction = null;
            sendLive(state, action);
            return;
        }
        state.pendingAction = action;
        if (state.timer === null) {
            const wait = Math.max(1, LIVE_MIXER_THROTTLE_MS - elapsed);
            state.timer = setTimeout(() => {
                state.timer = null;
                const pending = state.pendingAction;
                state.pendingAction = null;
                if (!pending || !isInMultiplayerSession()) {
                    return;
                }
                state.lastSentAt = Date.now();
                sendLive(state, pending);
            }, wait);
        }
    }

    /** Land every drag's preview in its shared doc and release every lock. */
    commitAll(): void {
        for (const [id, state] of [...this.drags]) {
            if (state.timer !== null) {
                clearTimeout(state.timer);
            }
            if (state.hadPreview) {
                syncLocalPreviewToYjs(state.bufferPath);
            }
            this.drags.delete(id);
            setSessionControlLock(state.bufferPath, state.controlId, false);
        }
    }
}
