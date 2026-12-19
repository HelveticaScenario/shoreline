import { UNITY_OUT_GAIN, type VuMeterDef } from '../../shared/dsl/vuMeterTypes';
import { trackGates } from '../../shared/dsl/trackGates';
import { setSmoothValue, setValue } from '../../shared/paramOps';
import type { MixerControlAction } from '../../shared/sessionTypes';
import type { ModelAnchors } from '../app/modelAnchors';
import { MixerGain } from './mixerGain';
import { MixerKnobs } from './mixerKnobs';
import { MixerMeters } from './mixerMeters';
import type { MixerEngine } from './mixerParts';
import { MixerSourceEdits } from './mixerSourceEdits';
import { MixerStore } from './mixerStore';
import { MixerTrackState } from './mixerTrackState';

/**
 * The mixer of the running patch, built around one store and one engine.
 * Its parts are its API: `store` holds the tracks' state, `meters` paints
 * them, `edits` places them in the source, and `gain`, `knobs` and `tracks`
 * are the gestures that set them. Every gesture follows one contract: a
 * plain one changes the running audio and the DSL source together, and a
 * code-only (Ctrl/Cmd) one changes the source alone, leaving a ghost of the
 * code-side value until a patch update applies it.
 */
export class MixerController {
    readonly store = new MixerStore();
    readonly meters = new MixerMeters(this.store);
    readonly edits = new MixerSourceEdits(this.store);
    readonly gain: MixerGain;
    readonly knobs: MixerKnobs;
    readonly tracks: MixerTrackState;
    private readonly engine: MixerEngine;

    constructor(engine: MixerEngine) {
        this.engine = engine;
        const parts = {
            edits: this.edits,
            engine,
            meters: this.meters,
            store: this.store,
        };
        this.gain = new MixerGain(parts);
        this.knobs = new MixerKnobs(parts);
        this.tracks = new MixerTrackState(parts);
    }

    /** Show an applied patch's tracks, built from buffer `sourceId` with
     *  `anchors` on their labels. The anchors are index-aligned with
     *  `outputs`, so the two always change together, here. Within the same
     *  buffer, each track's mute or solo clicked after `clickMark` keeps the
     *  value it shows and reconciles the engine's gates to match. */
    commit(
        outputs: VuMeterDef[],
        anchors: ModelAnchors | null,
        sourceId: string | null,
        clickMark: number | null = null,
        bufferPath?: string | null,
    ): void {
        const sameSource =
            sourceId === null ||
            this.edits.sourceId === null ||
            sourceId === this.edits.sourceId;
        this.edits.setSource(anchors, sourceId, bufferPath);
        if (this.store.commit(outputs, sameSource ? clickMark : null)) {
            this.tracks.reconcileGates(outputs, this.store.outputs);
        }
    }

    /** Apply a live mixer change received from a remote multiplayer peer. */
    applyRemote(key: string, action: MixerControlAction, live = false): void {
        const output = this.store.output(key);
        if (!output) {
            return;
        }
        const rampSeconds = live ? 0.08 : 0.03;
        if (action.type === 'gain') {
            if (!output.gain.moduleId) {
                return;
            }
            const raw = action.value ?? UNITY_OUT_GAIN;
            const gain = Math.min(10, Math.max(0, raw));
            void this.engine.setModuleParam(
                output.gain.moduleId,
                '_smoothControl',
                setSmoothValue(gain, rampSeconds),
            );
            this.store.updateOutput(key, (o) => ({
                ...o,
                gain: { ...o.gain, value: gain },
            }));
            this.store.setGhostProp(key, 'gain', undefined);
            this.meters.redraw(key);
            return;
        }
        if (action.type === 'pan') {
            if (!output.pan?.moduleId) {
                return;
            }
            const pan = Math.min(5, Math.max(-5, action.value ?? 0));
            void this.engine.setModuleParam(
                output.pan.moduleId,
                '_smoothControl',
                setSmoothValue(pan, rampSeconds),
            );
            this.store.updateOutput(key, (o) => ({
                ...o,
                pan: o.pan && { ...o.pan, value: pan },
            }));
            this.store.setGhostProp(key, 'pan', undefined);
            return;
        }
        if (action.type === 'send' || action.type === 'removeSend') {
            const send = output.sends?.find((s) => s.bus === action.target);
            if (!send?.moduleId) {
                return;
            }
            const value =
                action.type === 'send'
                    ? Math.min(5, Math.max(0, action.value))
                    : 0;
            void this.engine.setModuleParam(
                send.moduleId,
                '_smoothControl',
                setSmoothValue(value, rampSeconds),
            );
            this.store.updateOutput(key, (o) => ({
                ...o,
                sends: o.sends?.map((s) =>
                    s.bus === action.target ? { ...s, value } : s,
                ),
            }));
            this.store.setGhostProp(key, `send:${action.target}`, undefined);
            return;
        }
        if (action.type === 'state') {
            if (
                output.main ||
                output.muteModuleId == null ||
                (action.prop === 'solo' && output.isBus)
            ) {
                return;
            }
            this.store.markTrackClick(key, action.prop);
            const prevOutputs = this.store.outputs;
            const nextOutputs = prevOutputs.map((o) =>
                o.key === key ? { ...o, [action.prop]: action.value } : o,
            );
            const before = trackGates(
                prevOutputs.filter((o) => o.muteModuleId != null),
            );
            const after = trackGates(
                nextOutputs.filter((o) => o.muteModuleId != null),
            );
            for (const o of nextOutputs) {
                const { muteModuleId } = o;
                if (
                    muteModuleId != null &&
                    before.get(o.key) !== after.get(o.key)
                ) {
                    void this.engine.setModuleParam(
                        muteModuleId,
                        '$signal',
                        setValue(after.get(o.key) ? 5 : 0),
                    );
                }
            }
            this.store.setGhostProp(key, action.prop, undefined);
            this.store.updateOutput(key, (o) => ({
                ...o,
                [action.prop]: action.value,
            }));
        }
    }
}
