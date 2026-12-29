import { UNITY_OUT_GAIN } from '../../shared/dsl/vuMeterTypes';
import { setSmoothValue } from '../../shared/paramOps';
import type { MixerControlAction } from '../../shared/sessionTypes';
import type { ModelAnchors } from '../app/modelAnchors';
import {
    REMOTE_LIVE_RAMP_S,
    REMOTE_SETTLE_RAMP_S,
} from '../app/remoteControlPreview';
import { MixerGain } from './mixerGain';
import { MixerKnobs } from './mixerKnobs';
import { MixerMeters } from './mixerMeters';
import type { MixerEngine } from './mixerParts';
import { MixerSourceEdits } from './mixerSourceEdits';
import { allStrips, MixerStore, type PatchStrips } from './mixerStore';
import { MixerTrackState } from './mixerTrackState';
import { MixerVideo } from './mixerVideo';

/** An applied patch, as the mixers show it. */
interface MixerPatch extends PatchStrips {
    /** On the strips' labels, index-aligned with `allStrips`. */
    anchors: ModelAnchors | null;
    /** The stable id of the buffer the patch was built from. */
    sourceId: string | null;
    /** The path identity of that buffer. */
    bufferPath: string | null;
    /** The store's `trackClickMark` when the patch's run started. */
    clickMark?: number | null;
    /** Whether the engine lets each track be heard or shown, by key. */
    gates?: Readonly<Record<string, boolean>>;
    /** The engine's id of the patch. */
    updateId?: number;
}

/**
 * The mixers of the running patch, one for its sound and one for its
 * pictures, built around one store and one engine. Its parts are its API:
 * `store` holds the tracks' state, `meters` paints them, `edits` places them
 * in the source, and `gain`, `knobs`, `video` and `tracks` are the gestures that
 * set them. `gain` and `knobs` move the sound, `video` moves the pictures, and
 * `tracks` mutes and solos a track of either. Every gesture follows one contract:
 * a plain one changes the running patch and the DSL source together, and a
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
    readonly video: MixerVideo;
    private readonly engine: MixerEngine;
    /** The stable id of the buffer the shown patch was built from. */
    private sourceId: string | null = null;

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
        this.video = new MixerVideo(parts);
    }

    /** Show an applied patch's strips. The anchors are index-aligned with the
     *  strips, so the two always change together, here. Within the same buffer,
     *  each track's mute or solo clicked after `clickMark` keeps the value it
     *  shows and refreshes the gates from the engine. */
    commit({
        anchors,
        bufferPath,
        clickMark = null,
        gates,
        sourceId,
        updateId,
        ...strips
    }: MixerPatch): void {
        const sameSource =
            sourceId === null ||
            this.sourceId === null ||
            sourceId === this.sourceId;
        this.sourceId = sourceId;
        this.edits.buffer.set(anchors, bufferPath);
        this.tracks.setUpdate(updateId);
        if (this.store.commit(strips, sameSource ? clickMark : null, gates)) {
            this.tracks.reconcileGates(allStrips(strips), this.store.strips);
        }
    }

    /** Apply a live mixer change received from a remote multiplayer peer. */
    applyRemote(key: string, action: MixerControlAction, live = false): void {
        if (action.type === 'state') {
            this.tracks.play(key, action.prop, action.value);
            return;
        }
        const rampSeconds = live ? REMOTE_LIVE_RAMP_S : REMOTE_SETTLE_RAMP_S;
        if (action.type === 'video' || action.type === 'blend') {
            this.video.playRemote(key, action, rampSeconds);
            return;
        }
        const output = this.store.output(key);
        if (!output) {
            return;
        }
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
        }
    }
}
