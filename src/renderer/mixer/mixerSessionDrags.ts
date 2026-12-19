import type { CodeStyle } from '@shoreline/lang';
import { syncCommittedControlIntent } from '../app/slotRunState';
import type { MixerControlAction } from '../../shared/sessionTypes';
import {
    clearLocalControlsDiverged,
    isInMultiplayerSession,
    markLocalControlsDiverged,
    sendSessionLiveControl,
} from '../session/sessionBridge';
import {
    finishSessionControlDrag,
    setSessionControlLock,
} from '../session/sessionControlDrag';
import {
    applySessionCodePreview,
    getSessionModelText,
    resyncSessionModel,
    syncLocalPreviewToYjs,
} from '../session/sessionEditorBinding';
import { computeSemanticControlCommit } from '../../shared/controlCommit';
import { mixerControlLockId } from '../../shared/controlLockIds';
import { LiveThrottle } from '../session/liveThrottle';
import type { ControlEdit, MakeTrackEdit } from './mixerSourceEdits';

interface MixerSessionDrag {
    bufferPath: string;
    controlId: string;
    hadPreview: boolean;
    /** The latest action streamed live, which a flush ends the stream at. */
    liveAction: MixerControlAction | null;
    liveSends: LiveThrottle<MixerControlAction>;
    main: boolean | undefined;
    trackKey: string;
}

export const dragKey = (key: string, control: string) => `${key}:${control}`;

/** What the session drags need from the mixer's source edits. */
export interface MixerSessionHost {
    /** Whether track `key` feeds the main output. */
    mainOf(key: string): boolean | undefined;
    /**
     * Show `makeEdit` for track `key` as a preview in `target`'s model, or
     * `action` where the editor does not show the track's code.
     */
    preview(
        key: string,
        makeEdit: MakeTrackEdit,
        target: string,
        action: MixerControlAction | undefined,
    ): boolean;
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

/**
 * Preview `action` on track `trackKey` in `target`'s model, finding the track
 * by name; returns whether the model shows it and whether it takes the value
 * out of the track's code.
 */
export function previewMixerAction(
    target: string,
    trackKey: string,
    action: MixerControlAction,
    main: boolean | undefined,
    style: CodeStyle,
): { previewed: boolean; dropsTrack: boolean } {
    const source = getSessionModelText(target);
    const computed =
        source === null
            ? null
            : computeSemanticControlCommit(
                  source,
                  { action, bufferPath: target, kind: 'mixer', main, trackKey },
                  { style },
              );
    const previewed =
        computed !== null &&
        computed.result.applied &&
        computed.edits !== undefined &&
        applySessionCodePreview(target, computed.edits);
    return {
        dropsTrack: previewed && computed?.result.dropsTrack === true,
        previewed,
    };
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
        const previewed = this.host.preview(
            key,
            edit.makeEdit,
            bufferPath,
            edit.semanticAction,
        );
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
            this.host.preview(
                key,
                edit.makeEdit,
                bufferPath,
                edit.semanticAction,
            ) || hadPreview;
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
        const drag: MixerSessionDrag = {
            bufferPath,
            controlId,
            hadPreview: false,
            liveAction: null,
            liveSends: new LiveThrottle((action) => sendLive(drag, action)),
            main,
            trackKey,
        };
        this.drags.set(id, drag);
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
        state.liveSends.clear();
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
        if (action !== null) {
            state.liveAction = action;
            state.liveSends.queue(action);
        }
    }

    /**
     * Land every drag's preview in its shared doc and settle peers on its
     * latest value, so a run hears what the drags play. The drags keep their
     * locks: each still ends with its `release`.
     */
    commitAll(): void {
        for (const state of this.drags.values()) {
            state.liveSends.flush();
            if (state.liveAction && isInMultiplayerSession()) {
                sendSessionLiveControl({
                    action: state.liveAction,
                    bufferPath: state.bufferPath,
                    kind: 'mixer',
                    live: false,
                    main: state.main,
                    trackKey: state.trackKey,
                });
                clearLocalControlsDiverged();
            }
            state.liveAction = null;
            if (state.hadPreview && syncLocalPreviewToYjs(state.bufferPath)) {
                state.hadPreview = false;
            }
        }
    }
}
