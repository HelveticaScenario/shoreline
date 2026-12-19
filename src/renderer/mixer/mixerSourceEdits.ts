import type { editor } from 'monaco-editor';
import { type CodeStyle, type TrackSourceEdit } from '@shoreline/lang';
import { EditGesture, gestureOn } from '../app/editGesture';
import { cancelFrame, scheduleFrame } from '../app/frameTask';
import type { ModelAnchors } from '../app/modelAnchors';
import type { MixerControlAction } from '../../shared/sessionTypes';
import {
    activeSessionBufferPath,
    commitSessionControl,
    isInMultiplayerSession,
    modelUriToSessionBufferPath,
    sendSessionLiveControl,
} from '../session/sessionBridge';
import {
    applySessionCodePreview,
    getSessionModelText,
    modelUriToBufferId,
    syncLocalPreviewToYjs,
} from '../session/sessionEditorBinding';
import {
    dragKey,
    MixerSessionDrags,
    previewMixerAction,
    syncMixerIntent,
} from './mixerSessionDrags';
import type { MixerStore } from './mixerStore';

/** Builds a track's source edit from the document, the offset of the
 *  track's label, and the track's name. Null when the source has no editable
 *  form for the value; an edit that changes nothing when it already holds it. */
export type MakeTrackEdit = (
    source: string,
    anchor: number,
    name: string,
    style: CodeStyle,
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
    private readonly sessionDrags = new MixerSessionDrags({
        dropTrack: (key) =>
            this.store.updateOutput(key, (o) => ({ ...o, fromTrack: false })),
        mainOf: (key) => this.store.output(key)?.main,
        preview: (key, makeEdit, target, action) =>
            this.previewEditOnModel(key, makeEdit, target) ||
            (action !== undefined && this.previewAction(key, action, target)),
        syncIntent: (key, action, main, bufferPath) =>
            this.syncIntent(key, action, main, bufferPath),
    });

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
                    this.syncIntent(key, semanticAction, main, bufferPath);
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
            this.syncIntent(key, semanticAction, main);
        }
        return written;
    }

    /** Active session buffer path for the running mixer, or null when solo. */
    getSessionBufferPath(): string | null {
        return this.sessionBufferPath();
    }

    /** Acquire or release the multiplayer lock on a mixer control (e.g. on pointer down/up). */
    setControlLock(key: string, control: string, locked: boolean): void {
        this.sessionDrags.setLock(
            this.sessionBufferPath(),
            key,
            control,
            locked,
        );
    }

    /** End a session drag that another peer's lock took over: release the
     *  lock without committing, and drop this drag's preview from the
     *  model. */
    cancelDrag(key: string, control: string): void {
        this.sessionDrags.cancel(key, control);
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
        if (bufferPath) {
            this.sessionDrags.drag(
                bufferPath,
                key,
                control,
                edit,
                liveAudioChanged,
            );
            return;
        }
        const main = this.store.output(key)?.main;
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
                this.syncIntent(key, edit.semanticAction, main);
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
            this.sessionDrags.commitAll();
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
        if (bufferPath) {
            this.sessionDrags.release(
                bufferPath,
                key,
                control,
                edit,
                liveAudioChanged,
            );
            return;
        }
        const main = this.store.output(key)?.main;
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
            this.syncIntent(key, edit.semanticAction, main);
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

    /** Record `action` as the committed control intent of track `key`'s buffer. */
    private syncIntent(
        key: string,
        action: MixerControlAction,
        main: boolean | undefined,
        bufferPath?: string,
    ): void {
        const bufferId = this.targetBufferId(key);
        syncMixerIntent(
            bufferId,
            bufferPath ?? bufferId ?? '',
            action,
            main,
            key,
            this.codeStyle,
        );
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
        const edit = makeEdit(source, anchor, key, this.codeStyle);
        if (!edit) {
            return false;
        }
        const ok = applySessionCodePreview(target, [edit]);
        if (ok && edit.dropsTrack) {
            this.store.updateOutput(key, (o) => ({ ...o, fromTrack: false }));
        }
        return ok;
    }

    /** Preview `action` where the editor does not show track `key`'s code. */
    private previewAction(
        key: string,
        action: MixerControlAction,
        target: string,
    ): boolean {
        if (!this.codeStyle) {
            return false;
        }
        const { dropsTrack, previewed } = previewMixerAction(
            target,
            key,
            action,
            this.store.output(key)?.main,
            this.codeStyle,
        );
        if (dropsTrack) {
            this.store.updateOutput(key, (o) => ({ ...o, fromTrack: false }));
        }
        return previewed;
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
