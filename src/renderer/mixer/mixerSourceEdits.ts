import type { editor } from 'monaco-editor';
import {
    dialectForPath,
    type CodeStyle,
    type PatchDialect,
    type TrackSourceEdit,
} from '@shoreline/lang';
import { EditGesture, gestureOn } from '../app/editGesture';
import { cancelFrame, scheduleFrame } from '../app/frameTask';
import type { ModelAnchors } from '../app/modelAnchors';
import { syncCommittedControlIntent } from '../app/slotRunState';
import { mixerControlLockId } from '../../shared/controlLockIds';
import type { MixerControlAction } from '../../shared/sessionTypes';
import {
    activeSessionBufferPath,
    applySessionCodePreview,
    clearLocalControlsDiverged,
    commitSessionControl,
    getSessionModelText,
    isInMultiplayerSession,
    markLocalControlsDiverged,
    modelUriToBufferId,
    modelUriToSessionBufferPath,
    resyncSessionModel,
    sendSessionLiveControl,
    setSessionControlLock,
    syncLocalPreviewToYjs,
} from '../session/sessionBridge';
import type { MixerStore } from './mixerStore';

/** Minimum interval between live best-effort mixer updates streamed to peers (~30 Hz). */
const LIVE_MIXER_THROTTLE_MS = 33;

/** Builds a track's source edit from the document, the offset of the
 *  track's label, and the track's name. Null when the source has no editable
 *  form for the value; an edit that changes nothing when it already holds it. */
export type MakeTrackEdit = (
    source: string,
    anchor: number,
    name: string,
    style: CodeStyle,
    dialect: PatchDialect,
) => TrackSourceEdit | null;

/** How a control's value is written into the source. */
export interface ControlEdit {
    /** The value's literal, or null when the source holds none for it. */
    text: string | null;
    makeEdit: MakeTrackEdit;
    /** Semantic intent committed on mouse-up in multiplayer sessions. */
    semanticAction?: MixerControlAction;
}

/** A control being dragged. */
interface ControlDrag {
    frame: number | null;
    gesture: EditGesture | null;
    pending: (() => void) | null;
    previewTarget: string | null;
}

/** The literal a control's gesture moves. */
const VALUE = 'value';

const dragKey = (key: string, control: string) => `${key}:${control}`;

/**
 * Mirrors mixer control changes into the DSL source of the buffer the
 * mixer's tracks were built from, at each track's tracked label.
 */
export class MixerSourceEdits {
    private editor: editor.IStandaloneCodeEditor | null = null;
    /** Anchors on each track's label, index-aligned with the store's
     *  outputs; they follow the label as the user edits around it. */
    private anchors: ModelAnchors | null = null;
    /** The buffer the tracks were built from. It stays through a stop,
     *  while the mixer still shows those tracks. */
    private tracksSourceId: string | null = null;
    /** The buffer path the tracks were built from, for multiplayer commits. */
    private tracksBufferPath: string | null = null;
    /** The buffer the editor shows: edits reach the source only while it
     *  is the one the tracks came from. */
    private visibleBufferId: string | undefined = undefined;
    /** The controls being dragged, keyed `<meterKey>:<control>`. */
    private readonly drags = new Map<string, ControlDrag>();
    /** Active session locks and live throttle timers per dragged mixer control. */
    private readonly sessionDrags = new Map<
        string,
        {
            bufferPath: string;
            controlId: string;
            hadPreview: boolean;
            lastSentAt: number;
            main: boolean | undefined;
            pendingAction: MixerControlAction | null;
            timer: ReturnType<typeof setTimeout> | null;
            trackKey: string;
        }
    >();

    private codeStyle: CodeStyle | null = null;

    constructor(private readonly store: MixerStore) {}

    /** Formatting for inserted code (the user's Prettier options). */
    setCodeStyle(style: CodeStyle): void {
        this.codeStyle = style;
    }

    attachEditor(instance: editor.IStandaloneCodeEditor | null): void {
        this.editor = instance;
    }

    setVisibleBuffer(bufferId: string | undefined): void {
        this.visibleBufferId = bufferId;
    }

    /** Take over an applied patch's label anchors and source buffer. */
    setSource(
        anchors: ModelAnchors | null,
        sourceId: string | null,
        bufferPath?: string | null,
    ): void {
        this.anchors?.clear();
        this.anchors = anchors;
        this.tracksSourceId = sourceId;
        this.tracksBufferPath = bufferPath ?? null;
    }

    /**
     * Offset of the label of the track named `key` in the editor's source;
     * 0 for the main strip, which has no label. Null when the editor shows
     * another buffer than the tracks' own.
     */
    labelOffset(key: string): number | null {
        const idx = this.store.outputs.findIndex((o) => o.key === key);
        if (
            idx === -1 ||
            this.tracksSourceId === null ||
            this.visibleBufferId !== this.tracksSourceId
        ) {
            return null;
        }
        return this.store.outputs[idx].main
            ? 0
            : (this.anchors?.offsetOf(idx) ?? null);
    }

    /** Stable id of the buffer the tracks were built from. */
    get sourceId(): string | null {
        return this.tracksSourceId;
    }

    /**
     * Write the edit `makeEdit` builds for the track named `key`, as one
     * gesture. Returns whether an edit was written; skipped when the editor
     * shows another buffer than the tracks' own, or when the track has no
     * editable form for it (a non-literal value, a renamed label).
     */
    apply(
        key: string,
        makeEdit: MakeTrackEdit,
        semanticAction?: MixerControlAction,
        liveAudioChanged = true,
    ): boolean {
        const bufferPath = this.sessionBufferPath();
        const main = this.store.output(key)?.main;
        if (bufferPath) {
            if (semanticAction) {
                void commitSessionControl({
                    action: semanticAction,
                    bufferPath,
                    codeOnly: !liveAudioChanged || undefined,
                    kind: 'mixer',
                    main,
                    trackKey: key,
                }).then((res) => {
                    if (res.applied && res.dropsTrack) {
                        this.store.updateOutput(key, (o) => ({
                            ...o,
                            fromTrack: false,
                        }));
                    }
                });
                if (liveAudioChanged) {
                    sendSessionLiveControl({
                        action: semanticAction,
                        bufferPath,
                        kind: 'mixer',
                        main,
                        trackKey: key,
                    });
                    syncCommittedControlIntent(
                        this.targetBufferId(key),
                        {
                            action: semanticAction,
                            bufferPath,
                            kind: 'mixer',
                            main,
                            trackKey: key,
                        },
                        this.codeStyle ?? undefined,
                    );
                }
                return true;
            }
            return false;
        }
        const model = this.modelFor(key);
        if (!model) {
            return false;
        }
        const gesture = new EditGesture(model, this.editor);
        const written = this.write(gesture, key, makeEdit);
        gesture.end();
        if (written && liveAudioChanged && semanticAction) {
            const bufferId = this.targetBufferId(key);
            syncCommittedControlIntent(
                bufferId,
                {
                    action: semanticAction,
                    bufferPath: bufferId ?? '',
                    kind: 'mixer',
                    main,
                    trackKey: key,
                },
                this.codeStyle ?? undefined,
            );
        }
        return written;
    }

    /** Active session buffer path for the running mixer, or null when solo. */
    getSessionBufferPath(): string | null {
        return this.sessionBufferPath();
    }

    /** Acquire or release the multiplayer lock on a mixer control (e.g. on pointer down/up). */
    setControlLock(key: string, control: string, locked: boolean): void {
        const bufferPath = this.sessionBufferPath();
        const id = dragKey(key, control);
        const existing = this.sessionDrags.get(id);
        if (locked) {
            if (!bufferPath) {
                return;
            }
            const controlId = mixerControlLockId(key, control);
            if (!existing) {
                this.sessionDrags.set(id, {
                    bufferPath,
                    controlId,
                    hadPreview: false,
                    lastSentAt: 0,
                    main: this.store.output(key)?.main,
                    pendingAction: null,
                    timer: null,
                    trackKey: key,
                });
                setSessionControlLock(bufferPath, controlId, true);
            }
        } else if (existing) {
            if (existing.timer !== null) {
                clearTimeout(existing.timer);
                existing.timer = null;
            }
            existing.pendingAction = null;
            this.sessionDrags.delete(id);
            setSessionControlLock(
                existing.bufferPath,
                existing.controlId,
                false,
            );
        }
    }

    /** A step of a drag on track `key`'s `control`, written on the next
     *  frame. */
    drag(
        key: string,
        control: string,
        edit: ControlEdit,
        liveAudioChanged = true,
    ): void {
        const bufferPath = this.sessionBufferPath();
        const main = this.store.output(key)?.main;
        if (bufferPath) {
            const previewed = this.previewEditOnModel(
                key,
                edit.makeEdit,
                bufferPath,
            );
            if (liveAudioChanged) {
                markLocalControlsDiverged();
                if (edit.semanticAction) {
                    syncCommittedControlIntent(
                        this.targetBufferId(key),
                        {
                            action: edit.semanticAction,
                            bufferPath,
                            kind: 'mixer',
                            main,
                            trackKey: key,
                        },
                        this.codeStyle ?? undefined,
                    );
                }
            }
            if (edit.semanticAction) {
                this.setControlLock(key, control, true);
                const state = this.sessionDrags.get(dragKey(key, control));
                if (state) {
                    if (previewed) {
                        state.hadPreview = true;
                    }
                    state.main = main;
                    if (liveAudioChanged) {
                        const action = edit.semanticAction;
                        const now = Date.now();
                        const elapsed = now - state.lastSentAt;
                        if (
                            elapsed >= LIVE_MIXER_THROTTLE_MS &&
                            state.timer === null
                        ) {
                            state.lastSentAt = now;
                            state.pendingAction = null;
                            sendSessionLiveControl({
                                action,
                                bufferPath: state.bufferPath,
                                kind: 'mixer',
                                live: true,
                                main: state.main,
                                trackKey: state.trackKey,
                            });
                        } else {
                            state.pendingAction = action;
                            if (state.timer === null) {
                                const wait = Math.max(
                                    1,
                                    LIVE_MIXER_THROTTLE_MS - elapsed,
                                );
                                state.timer = setTimeout(() => {
                                    state.timer = null;
                                    const pending = state.pendingAction;
                                    state.pendingAction = null;
                                    if (!pending || !isInMultiplayerSession()) {
                                        return;
                                    }
                                    state.lastSentAt = Date.now();
                                    sendSessionLiveControl({
                                        action: pending,
                                        bufferPath: state.bufferPath,
                                        kind: 'mixer',
                                        live: true,
                                        main: state.main,
                                        trackKey: state.trackKey,
                                    });
                                }, wait);
                            }
                        }
                    }
                }
            }
            return;
        }
        const drag = this.dragOf(key, control);
        cancelFrame(drag, 'frame');
        const write = () => {
            drag.pending = null;
            const bufferId = this.targetBufferId(key);
            if (
                bufferId &&
                this.previewEditOnModel(key, edit.makeEdit, bufferId)
            ) {
                drag.previewTarget = bufferId;
            } else {
                this.writeControl(drag, key, edit);
            }
            if (liveAudioChanged && edit.semanticAction) {
                syncCommittedControlIntent(
                    bufferId,
                    {
                        action: edit.semanticAction,
                        bufferPath: bufferId ?? '',
                        kind: 'mixer',
                        main,
                        trackKey: key,
                    },
                    this.codeStyle ?? undefined,
                );
            }
        };
        drag.pending = write;
        scheduleFrame(drag, 'frame', write);
    }

    /** Write any drag edits waiting for the next frame into the source now. */
    flush(): void {
        if (this.sessionBufferPath()) {
            for (const drag of this.drags.values()) {
                cancelFrame(drag, 'frame');
                drag.pending = null;
                drag.previewTarget = null;
            }
            for (const [id, state] of [...this.sessionDrags]) {
                if (state.timer !== null) {
                    clearTimeout(state.timer);
                }
                if (state.hadPreview) {
                    syncLocalPreviewToYjs(state.bufferPath);
                }
                this.sessionDrags.delete(id);
                setSessionControlLock(state.bufferPath, state.controlId, false);
            }
            return;
        }
        for (const drag of this.drags.values()) {
            if (drag.pending) {
                cancelFrame(drag, 'frame');
                drag.pending();
            }
            if (drag.previewTarget) {
                syncLocalPreviewToYjs(drag.previewTarget);
                drag.previewTarget = null;
            }
        }
    }

    /** Update the path identity of the running patch buffer (e.g. after rename). */
    setBufferPath(bufferPath: string | null): void {
        this.tracksBufferPath = bufferPath;
    }

    /** Write a control's final value and end its drag, if it is in one. */
    release(
        key: string,
        control: string,
        edit: ControlEdit,
        liveAudioChanged = true,
    ): void {
        const bufferPath = this.sessionBufferPath();
        const main = this.store.output(key)?.main;
        if (bufferPath) {
            const id = dragKey(key, control);
            const state = this.sessionDrags.get(id);
            if (state?.timer !== null && state?.timer !== undefined) {
                clearTimeout(state.timer);
                state.timer = null;
                state.pendingAction = null;
            }
            const previewed =
                this.previewEditOnModel(key, edit.makeEdit, bufferPath) ||
                Boolean(state?.hadPreview);
            if (edit.semanticAction) {
                if (liveAudioChanged) {
                    sendSessionLiveControl({
                        action: edit.semanticAction,
                        bufferPath,
                        kind: 'mixer',
                        live: false,
                        main,
                        trackKey: key,
                    });
                    syncCommittedControlIntent(
                        this.targetBufferId(key),
                        {
                            action: edit.semanticAction,
                            bufferPath,
                            kind: 'mixer',
                            main,
                            trackKey: key,
                        },
                        this.codeStyle ?? undefined,
                    );
                    clearLocalControlsDiverged();
                }
                const synced = previewed && syncLocalPreviewToYjs(bufferPath);
                if (!synced) {
                    void commitSessionControl({
                        action: edit.semanticAction,
                        bufferPath,
                        codeOnly: !liveAudioChanged || undefined,
                        kind: 'mixer',
                        main,
                        trackKey: key,
                    }).then((res) => {
                        if (res.applied && res.dropsTrack) {
                            this.store.updateOutput(key, (o) => ({
                                ...o,
                                fromTrack: false,
                            }));
                        } else if (!res.applied && previewed) {
                            resyncSessionModel(bufferPath);
                        }
                    });
                }
            }
            this.setControlLock(key, control, false);
            return;
        }
        const drag = this.dragOf(key, control);
        this.drags.delete(dragKey(key, control));
        cancelFrame(drag, 'frame');
        drag.pending = null;
        const bufferId = this.targetBufferId(key);
        const previewed =
            (bufferId !== null &&
                this.previewEditOnModel(key, edit.makeEdit, bufferId)) ||
            drag.previewTarget !== null;
        if (previewed && (drag.previewTarget ?? bufferId)) {
            syncLocalPreviewToYjs((drag.previewTarget ?? bufferId)!);
            drag.previewTarget = null;
        } else {
            this.writeControl(drag, key, edit);
            drag.gesture?.end();
        }
        if (liveAudioChanged && edit.semanticAction) {
            syncCommittedControlIntent(
                bufferId,
                {
                    action: edit.semanticAction,
                    bufferPath: bufferId ?? '',
                    kind: 'mixer',
                    main,
                    trackKey: key,
                },
                this.codeStyle ?? undefined,
            );
        }
    }

    private sessionBufferPath(): string | null {
        if (this.tracksBufferPath) {
            return activeSessionBufferPath(this.tracksBufferPath);
        }
        if (
            this.tracksSourceId !== null &&
            this.visibleBufferId === this.tracksSourceId &&
            isInMultiplayerSession()
        ) {
            return modelUriToSessionBufferPath(this.editor?.getModel()?.uri);
        }
        return null;
    }

    private dragOf(key: string, control: string): ControlDrag {
        const id = dragKey(key, control);
        let drag = this.drags.get(id);
        if (!drag) {
            drag = {
                frame: null,
                gesture: null,
                pending: null,
                previewTarget: null,
            };
            this.drags.set(id, drag);
        }
        return drag;
    }

    private targetBufferId(key: string): string | null {
        if (this.tracksBufferPath) {
            return this.tracksBufferPath;
        }
        const model = this.modelFor(key);
        return model ? modelUriToBufferId(model.uri) : null;
    }

    private previewEditOnModel(
        key: string,
        makeEdit: MakeTrackEdit,
        target: string,
    ): boolean {
        const anchor = this.labelOffset(key);
        if (anchor === null || !this.codeStyle) {
            return false;
        }
        const source = getSessionModelText(target);
        if (source === null) {
            return false;
        }
        const model = this.modelFor(key);
        const edit = makeEdit(
            source,
            anchor,
            key,
            this.codeStyle,
            dialectForPath(model?.uri.toString() ?? target),
        );
        if (!edit) {
            return false;
        }
        const ok = applySessionCodePreview(target, [edit]);
        if (ok && edit.dropsTrack) {
            this.store.updateOutput(key, (o) => ({ ...o, fromTrack: false }));
        }
        return ok;
    }

    /** The model that holds the code of the track named `key`, or null when
     *  the editor shows another buffer. */
    private modelFor(key: string): editor.ITextModel | null {
        return this.labelOffset(key) === null
            ? null
            : (this.editor?.getModel() ?? null);
    }

    /** Replace the control's literal, or write it as the code has it. */
    private writeControl(
        drag: ControlDrag,
        key: string,
        { makeEdit, text }: ControlEdit,
    ): void {
        const model = this.modelFor(key);
        if (!model) {
            return;
        }
        const gesture = gestureOn(drag.gesture, model, this.editor);
        drag.gesture = gesture;
        if (text === null) {
            this.write(gesture, key, makeEdit);
            return;
        }
        gesture.writeLiterals(
            [{ key: VALUE, text: () => text }],
            () => new Map(),
            () => this.write(gesture, key, makeEdit),
        );
    }

    private write(
        gesture: EditGesture,
        key: string,
        makeEdit: MakeTrackEdit,
    ): boolean {
        // The main strip's anchor is 0: its edit finds its own place.
        const anchor = this.labelOffset(key);
        const edit =
            anchor === null || !this.codeStyle
                ? null
                : makeEdit(
                      gesture.model.getValue(),
                      anchor,
                      key,
                      this.codeStyle,
                      dialectForPath(gesture.model.uri.toString()),
                  );
        if (!edit) {
            return false;
        }
        gesture.write(edit, VALUE);
        if (edit.dropsTrack) {
            // The label's value is its expression again, so later option
            // edits append a `.track(...)` to it.
            this.store.updateOutput(key, (o) => ({ ...o, fromTrack: false }));
        }
        return true;
    }
}
