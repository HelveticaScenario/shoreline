import {
    computeTrackOptionEdit,
    computeTrackSendEdit,
    formatControlValue,
} from '@shoreline/lang';
import { setValue } from '../../shared/paramOps';
import type { VuMeterDef } from '../../shared/dsl/vuMeterTypes';
import { type KnobId, busOfKnob, knobControl } from './mixerKnobId';
import type { MixerParts } from './mixerParts';
import type { ControlEdit } from './mixerSourceEdits';

/** `output` with knob `id`'s control showing `value`. */
function withValue(output: VuMeterDef, id: KnobId, value: number): VuMeterDef {
    if (id === 'pan') {
        return { ...output, pan: output.pan && { ...output.pan, value } };
    }
    const bus = busOfKnob(id);
    return {
        ...output,
        sends: output.sends?.map((s) => (s.bus === bus ? { ...s, value } : s)),
    };
}

/** Writes `value` into the source; a release (`final`) at 0 removes a send, or
 *  a pan's option. */
function knobEdit(
    outputs: readonly VuMeterDef[],
    output: VuMeterDef,
    id: KnobId,
    value: number,
    final: boolean,
): ControlEdit {
    const fromTrack = output.fromTrack === true;
    const option = final && value === 0 ? null : value;
    const text = option === null ? null : formatControlValue(option);
    if (id === 'pan') {
        return {
            makeEdit: (source, anchor, name, style, dialect) =>
                computeTrackOptionEdit(
                    source,
                    anchor,
                    name,
                    'pan',
                    option,
                    fromTrack,
                    style,
                    dialect,
                ),
            semanticAction: { fromTrack, type: 'pan', value: option },
            text,
        };
    }
    const buses = new Set(outputs.filter((o) => o.isBus).map((o) => o.key));
    const bus = busOfKnob(id);
    return {
        makeEdit: (source, anchor, name, style, dialect) =>
            computeTrackSendEdit(
                source,
                anchor,
                name,
                bus,
                option,
                fromTrack,
                buses,
                style,
                dialect,
            ),
        semanticAction:
            option === null
                ? { fromTrack, target: bus, type: 'removeSend' }
                : { fromTrack, target: bus, type: 'send', value },
        text,
    };
}

/**
 * Apply a knob gesture to the audio or, code-only, to the ghost alone; a
 * code-side value equal to the audio's drops the ghost. Returns whether the
 * knob is one the gesture sets.
 */
function applyGesture(
    { store, engine }: MixerParts,
    key: string,
    id: KnobId,
    value: number,
    codeOnly: boolean,
): boolean {
    const output = store.output(key);
    const control = output && knobControl(output, id);
    if (!output || !control?.moduleId) {
        return false;
    }
    if (codeOnly) {
        if (!output.sourceLocation) {
            return false;
        }
        store.setGhostProp(
            key,
            id,
            value === control.value ? undefined : value,
        );
        return true;
    }
    if (control.value !== value) {
        void engine.setModuleParam(
            control.moduleId,
            '_smoothControl',
            setValue(value),
        );
        store.updateOutput(key, (o) => withValue(o, id, value));
    }
    store.setGhostProp(key, id, undefined);
    return true;
}

/** The pan knobs and send dials of the mixer's tracks. */
export class MixerKnobs {
    constructor(private readonly parts: MixerParts) {}

    /**
     * A drag on a pan knob or send dial: drive the knob's lifted control
     * live and write the value into the track's `.track()` once per frame. A
     * code-only (Ctrl/Cmd) gesture writes the source alone and leaves a ghost
     * of the code-side value on the knob until a patch update applies it.
     */
    change(key: string, id: KnobId, value: number, codeOnly: boolean): void {
        const edit = this.set(key, id, value, codeOnly, false);
        if (edit) {
            this.parts.edits.drag(key, id, edit, !codeOnly);
        }
    }

    /** The release of a knob drag, or a reset or revert: write the final
     *  value. */
    commit(key: string, id: KnobId, value: number, codeOnly: boolean): void {
        const edit = this.set(key, id, value, codeOnly, true);
        if (edit) {
            this.parts.edits.release(key, id, edit, !codeOnly);
        }
    }

    /** Apply a gesture's value; the edit that writes it, or null for a knob
     *  the gesture does not set. */
    private set(
        key: string,
        id: KnobId,
        value: number,
        codeOnly: boolean,
        final: boolean,
    ): ControlEdit | null {
        const { parts } = this;
        const { outputs } = parts.store;
        const output = parts.store.output(key);
        return output && applyGesture(parts, key, id, value, codeOnly)
            ? knobEdit(outputs, output, id, value, final)
            : null;
    }
}
