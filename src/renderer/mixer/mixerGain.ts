import {
    computeSetMainGainEdit,
    computeTrackOptionEdit,
    formatControlValue,
} from '@shoreline/lang';
import { setValue } from '../../shared/paramOps';
import {
    DEFAULT_OUTPUT_GAIN,
    UNITY_OUT_GAIN,
    dbToOutGain,
    outGainToDb,
    type VuMeterDef,
} from '../../shared/dsl/vuMeterTypes';
import type { MixerParts } from './mixerParts';
import type { ControlEdit } from './mixerSourceEdits';

/** The output a fader gesture on `key` sets, when its gain is one it can. */
function faderTarget(
    { store }: MixerParts,
    key: string,
): (VuMeterDef & { gain: { moduleId: string } }) | null {
    const output = store.output(key);
    return output?.gain.moduleId
        ? (output as VuMeterDef & { gain: { moduleId: string } })
        : null;
}

/** Writes `gain` into the source: the track's `gain` option, removed at
 *  unity when `unityRemoved`, or $setMainGain for the master. */
function gainEdit(
    output: VuMeterDef,
    gain: number,
    unityRemoved = false,
): ControlEdit {
    const text = formatControlValue(gain);
    if (output.main) {
        return {
            makeEdit: (source, _anchor, _name, _style, dialect) =>
                computeSetMainGainEdit(source, gain, dialect),
            semanticAction: { type: 'gain', value: gain },
            text,
        };
    }
    const value = unityRemoved && gain === UNITY_OUT_GAIN ? null : gain;
    const fromTrack = output.fromTrack === true;
    return {
        makeEdit: (source, anchor, name, style, dialect) =>
            computeTrackOptionEdit(
                source,
                anchor,
                name,
                'gain',
                value,
                fromTrack,
                style,
                dialect,
            ),
        semanticAction: { fromTrack, type: 'gain', value },
        text: value === null ? null : text,
    };
}

/** Drive the gain's lifted control and show `gain` as the audio's value. */
function setLiveGain(
    { store, engine }: MixerParts,
    output: VuMeterDef & { gain: { moduleId: string } },
    gain: number,
): void {
    void engine.setModuleParam(
        output.gain.moduleId,
        '_smoothControl',
        setValue(gain),
    );
    store.updateOutput(output.key, (o) => ({
        ...o,
        gain: { ...o.gain, value: gain },
    }));
    store.setGhostProp(output.key, 'gain', undefined);
}

/** The gain faders of the mixer's meters. */
export class MixerGain {
    constructor(private readonly parts: MixerParts) {}

    /**
     * Fader drag on a meter: drive the gain live and repaint the triangle
     * at once (the meter loop only runs while the clock does); the source
     * follows once per frame. A code-only drag leaves the audio and the solid
     * triangle alone and moves only the ghost triangle.
     */
    change(key: string, db: number, codeOnly: boolean): void {
        const { parts } = this;
        const { store, edits, meters } = parts;
        const output = faderTarget(parts, key);
        if (!output) {
            return;
        }
        // Snap to 0.5 dB steps; the scale floor means silence.
        const snappedDb = Math.round(db * 2) / 2;
        const gain =
            snappedDb <= -60
                ? 0
                : Number(dbToOutGain(snappedDb).toPrecision(4));
        const edit = gainEdit(output, gain);

        if (codeOnly) {
            if (!output.main && !output.sourceLocation) {
                return;
            }
            if (gain === store.ghost(key)?.gain) {
                return;
            }
            store.setGhostProp(
                key,
                'gain',
                gain === output.gain.value ? undefined : gain,
            );
            meters.redraw(key);
            edits.drag(key, 'gain', edit, false);
            return;
        }

        if (gain === output.gain.value) {
            return;
        }
        setLiveGain(parts, output, gain);
        meters.redraw(key, gain === 0 ? -Infinity : snappedDb);
        edits.drag(key, 'gain', edit);
    }

    /** Drag released: flush the final gain into the source immediately. */
    commit(key: string, codeOnly: boolean): void {
        const { parts } = this;
        const { store, edits } = parts;
        const output = store.output(key);
        if (!output) {
            return;
        }
        const gain = codeOnly
            ? (store.ghost(key)?.gain ?? output.gain.value)
            : output.gain.value;
        if (gain === null) {
            return;
        }
        if (output.gain.moduleId) {
            edits.release(key, 'gain', gainEdit(output, gain), !codeOnly);
        }
    }

    /** Revert the source to the gain the audio is running, dropping the
     *  ghost; unity reverts by removing the option. No-op when code and
     *  audio agree. */
    revert(key: string): void {
        const { parts } = this;
        const { store, edits, meters } = parts;
        const output = faderTarget(parts, key);
        const audioGain = output?.gain.value ?? null;
        if (
            !output ||
            audioGain === null ||
            store.ghost(key)?.gain === undefined
        ) {
            return;
        }
        edits.release(key, 'gain', gainEdit(output, audioGain, true), false);
        store.setGhostProp(key, 'gain', undefined);
        meters.redraw(key);
    }

    /** Back to the default gain: unity for a track, whose option is removed,
     *  and the main gain default for the master. */
    reset(key: string): void {
        const { parts } = this;
        const { edits, meters } = parts;
        const output = faderTarget(parts, key);
        if (!output) {
            return;
        }
        const resetValue = output.main ? DEFAULT_OUTPUT_GAIN : UNITY_OUT_GAIN;
        edits.release(key, 'gain', gainEdit(output, resetValue, true));
        setLiveGain(parts, output, resetValue);
        meters.redraw(key, outGainToDb(resetValue));
    }
}
