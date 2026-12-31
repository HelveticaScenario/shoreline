import type { editor } from 'monaco-editor';
import type { CodeStyle, SourceEdit } from '@shoreline/lang';
import { EditGesture, gestureOn } from '../app/editGesture';
import { cancelFrame, scheduleFrame } from '../app/frameTask';
import type { HistoryCommand } from '../app/hooks/useControls';
import { computeSemanticControlCommit } from '../../shared/controlCommit';
import type {
    MixerControlAction,
    SemanticControlIntent,
} from '../../shared/sessionTypes';
import {
    commitSessionControl,
    sendSessionLiveControl,
} from '../session/sessionBridge';
import { runBufferHistory } from '../session/sessionBufferHooks';
import {
    commitOfEdit,
    isPreviewWritable,
    previewSemanticIntent,
} from '../session/sessionEditorBinding';
import {
    dragKey,
    MixerSessionDrags,
    syncMixerIntent,
} from './mixerSessionDrags';
import type { MixerStore } from './mixerStore';
import { TracksBuffer } from './tracksBuffer';

/** Builds a track's source edit from the document, the offset of the
 *  track's label, and the track's name. Null when the source has no editable
 *  form for the value; an edit that changes nothing when it already holds it. */
export type MakeTrackEdit = (
    source: string,
    anchor: number,
    name: string,
    style: CodeStyle,
) => SourceEdit | null;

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
}

/** The literal a control's gesture moves. */
const VALUE = 'value';

/**
 * Mirrors mixer control changes into the DSL source of the buffer the
 * mixer's tracks were built from, at each track's tracked label.
 */
export class MixerSourceEdits {
    /** The buffer the tracks were built from. */
    readonly buffer = new TracksBuffer();
    /** The controls being dragged, keyed `<meterKey>:<control>`. */
    private readonly drags = new Map<string, ControlDrag>();
    private readonly sessionDrags = new MixerSessionDrags({
        mainOf: (key) => this.store.strip(key)?.main,
        preview: (key, edit, target) => this.preview(key, edit, target),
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
        this.buffer.editor = instance;
    }

    /** Take the path identity of the buffer the editor shows. */
    setVisibleBuffer(path: string | undefined): void {
        this.buffer.visiblePath = path;
    }

    /**
     * Offset of the label of the track named `key` in the editor's source;
     * 0 for the main strip, which has no label. Null when the editor shows
     * another buffer than the tracks' own.
     */
    labelOffset(key: string): number | null {
        return this.showsTracks() ? this.offsetInSource(key) : null;
    }

    /** Whether the editor shows the buffer the tracks were built from. */
    showsTracks(): boolean {
        return this.buffer.isShown();
    }

    /** `labelOffset` in the tracks' own buffer, shown or not. */
    private offsetInSource(key: string): number | null {
        const idx = this.store.strips.findIndex((s) => s.key === key);
        if (idx === -1 || this.buffer.path === null) {
            return null;
        }
        return this.store.strip(key)?.main ? 0 : this.buffer.labelOffset(idx);
    }

    /**
     * Write the edit `makeEdit` builds for the track named `key`, as one
     * gesture. Returns whether an edit was written; skipped when the tracks'
     * buffer is closed, or when the track has no editable form for it (a
     * non-literal value, a renamed label).
     */
    apply(
        key: string,
        makeEdit: MakeTrackEdit,
        semanticAction?: MixerControlAction,
        liveAudioChanged = true,
    ): boolean {
        const bufferPath = this.buffer.sessionPath();
        const main = this.store.strip(key)?.main;
        if (bufferPath) {
            if (semanticAction) {
                void commitSessionControl({
                    action: semanticAction,
                    bufferPath,
                    codeOnly: !liveAudioChanged || undefined,
                    kind: 'mixer',
                    main,
                    trackKey: key,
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
        const gesture = new EditGesture(model, this.buffer.editor);
        const written = this.write(gesture, key, makeEdit);
        gesture.end();
        if (written && liveAudioChanged && semanticAction) {
            this.syncIntent(key, semanticAction, main);
        }
        return written;
    }

    /**
     * Whether the code can take `edit` of track `key`'s `control`. In a session
     * it can where this window has no copy to look at. The patch is not read
     * for a control whose drag has its literal, as each step of one asks this.
     */
    canWrite(
        key: string,
        control: string,
        edit: Pick<ControlEdit, 'makeEdit' | 'semanticAction'>,
    ): boolean {
        const model = this.modelFor(key);
        return model
            ? this.dragHolds(key, control, edit.semanticAction) ||
                  this.editOf(model, key, edit.makeEdit) !== null
            : this.buffer.sessionPath() !== null;
    }

    /** Whether the drag of track `key`'s `control` has found the literal that
     *  `action` writes, and it is still there. */
    private dragHolds(
        key: string,
        control: string,
        action: MixerControlAction | undefined,
    ): boolean {
        const target = this.buffer.sessionPath();
        if (target === null) {
            const drag = this.drags.get(dragKey(key, control));
            return drag?.gesture?.holds(VALUE) ?? false;
        }
        return (
            action !== undefined &&
            isPreviewWritable(target, this.intentOf(key, action, target))
        );
    }

    /** `action` on track `key`, whose code is in `bufferPath`. */
    private intentOf(
        key: string,
        action: MixerControlAction,
        bufferPath: string,
    ): SemanticControlIntent {
        return {
            action,
            bufferPath,
            kind: 'mixer',
            main: this.store.strip(key)?.main,
            trackKey: key,
        };
    }

    /** Active session buffer path for the running mixer, or null when solo. */
    getSessionBufferPath(): string | null {
        return this.buffer.sessionPath();
    }

    /** Acquire or release the multiplayer lock on a mixer control (e.g. on pointer down/up). */
    setControlLock(key: string, control: string, locked: boolean): void {
        this.sessionDrags.setLock(
            this.buffer.sessionPath(),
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
        const bufferPath = this.buffer.sessionPath();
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
        const main = this.store.strip(key)?.main;
        const drag = this.dragOf(key, control);
        cancelFrame(drag, 'frame');
        const write = () => {
            drag.pending = null;
            this.writeControl(drag, key, edit);
            if (liveAudioChanged && edit.semanticAction) {
                this.syncIntent(key, edit.semanticAction, main);
            }
        };
        drag.pending = write;
        scheduleFrame(drag, 'frame', write);
    }

    /** Write any drag edits waiting for the next frame into the source now. */
    flush(): void {
        if (this.buffer.sessionPath()) {
            for (const drag of this.drags.values()) {
                cancelFrame(drag, 'frame');
                drag.pending = null;
            }
            this.sessionDrags.commitAll();
            return;
        }
        for (const drag of this.drags.values()) {
            if (drag.pending) {
                cancelFrame(drag, 'frame');
                drag.pending();
            }
        }
    }

    /** Write a control's final value and end its drag, if it is in one. */
    release(
        key: string,
        control: string,
        edit: ControlEdit,
        liveAudioChanged = true,
    ): void {
        const drag = this.dragOf(key, control);
        this.drags.delete(dragKey(key, control));
        cancelFrame(drag, 'frame');
        drag.pending = null;
        const bufferPath = this.buffer.sessionPath();
        if (bufferPath) {
            // The buffer may have joined the session under a solo drag.
            drag.gesture?.end();
            this.sessionDrags.release(
                bufferPath,
                key,
                control,
                edit,
                liveAudioChanged,
            );
            return;
        }
        const main = this.store.strip(key)?.main;
        this.writeControl(drag, key, edit);
        drag.gesture?.end();
        if (liveAudioChanged && edit.semanticAction) {
            this.syncIntent(key, edit.semanticAction, main);
        }
    }

    /**
     * Undo or redo in the tracks' buffer while the editor shows another one.
     * Does nothing once the tracks' buffer is closed.
     */
    runHistoryUnseen(command: HistoryCommand): void {
        if (this.buffer.path) {
            runBufferHistory(this.buffer.path, command);
        }
    }

    private dragOf(key: string, control: string): ControlDrag {
        const id = dragKey(key, control);
        let drag = this.drags.get(id);
        if (!drag) {
            drag = { frame: null, gesture: null, pending: null };
            this.drags.set(id, drag);
        }
        return drag;
    }

    /** Record `action` as the committed control intent of track `key`'s buffer. */
    private syncIntent(
        key: string,
        action: MixerControlAction,
        main: boolean | undefined,
        bufferPath?: string,
    ): void {
        const bufferId = this.buffer.path;
        syncMixerIntent(
            bufferId,
            bufferPath ?? bufferId ?? '',
            action,
            main,
            key,
            this.codeStyle,
        );
    }

    /** Preview `edit` on `target`'s model: at track `key`'s label, or by the
     *  track's name where the editor does not show its code. */
    private preview(
        key: string,
        { makeEdit, semanticAction: action }: ControlEdit,
        target: string,
    ): boolean {
        const style = this.codeStyle;
        if (!style || !action) {
            return false;
        }
        const intent = this.intentOf(key, action, target);
        const anchor = this.labelOffset(key);
        return previewSemanticIntent(target, intent, {
            commit(source) {
                const edit =
                    anchor === null
                        ? null
                        : makeEdit(source, anchor, key, style);
                return edit
                    ? commitOfEdit(source, edit)
                    : computeSemanticControlCommit(source, intent, style);
            },
        });
    }

    /** The model that holds the code of the track named `key`, or null when
     *  its buffer is closed. */
    private modelFor(key: string): editor.ITextModel | null {
        return this.offsetInSource(key) === null ? null : this.buffer.model();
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
        const gesture = gestureOn(drag.gesture, model, this.buffer.editor);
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

    /** The edit `makeEdit` builds for the track named `key` in `model`. */
    private editOf(
        model: editor.ITextModel,
        key: string,
        makeEdit: MakeTrackEdit,
    ): SourceEdit | null {
        // The main strip's anchor is 0: its edit finds its own place.
        const anchor = this.offsetInSource(key);
        return anchor === null || !this.codeStyle
            ? null
            : makeEdit(model.getValue(), anchor, key, this.codeStyle);
    }

    private write(
        gesture: EditGesture,
        key: string,
        makeEdit: MakeTrackEdit,
    ): boolean {
        const edit = this.editOf(gesture.model, key, makeEdit);
        if (!edit) {
            return false;
        }
        gesture.write(edit, VALUE);
        return true;
    }
}
