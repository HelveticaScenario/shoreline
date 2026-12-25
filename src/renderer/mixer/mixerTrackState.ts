import { computeTrackStateEdit, type TrackState } from '@shoreline/lang';
import type { VuMeterDef } from '../../shared/dsl/vuMeterTypes';
import type { MixerParts } from './mixerParts';

/** The mute and solo buttons of the mixer's tracks. */
export class MixerTrackState {
    constructor(private readonly parts: MixerParts) {}

    /**
     * A click on a track's mute or solo. The two toggle on their own, and a
     * soloed track plays whether or not it is muted. A plain click sets the
     * track's flags in the engine, which reopens or shuts every gate the
     * change reaches (solo reaches across tracks and groups), and rewrites
     * the track's label prefix, with no patch re-eval. A code-only click
     * edits the source alone: the audio keeps running and the button's outer
     * (code) section ghosts until a patch update applies it.
     */
    toggle(key: string, prop: 'mute' | 'solo', codeOnly: boolean): void {
        const { store, edits } = this.parts;
        const audio = store.output(key);
        // A bus has no solo.
        if (!audio || (prop === 'solo' && audio.isBus)) {
            return;
        }
        // What the code says, which a code-only click may have set apart from
        // the audio.
        const ghost = store.ghost(key);
        const code: TrackState = {
            mute: ghost?.mute ?? audio.mute,
            solo: ghost?.solo ?? audio.solo,
        };
        const writeState = (
            state: TrackState,
            nextPropValue: boolean,
            liveAudioChanged: boolean,
        ) =>
            edits.apply(
                key,
                (source, anchor, name, _style) =>
                    computeTrackStateEdit(source, anchor, name, state),
                { prop, type: 'state', value: nextPropValue },
                liveAudioChanged,
            );

        if (codeOnly) {
            const nextPropValue = !code[prop];
            const nextCode = { ...code, [prop]: nextPropValue };
            if (writeState(nextCode, nextPropValue, false)) {
                store.setGhostProp(
                    key,
                    prop,
                    nextCode[prop] === audio[prop] ? undefined : nextCode[prop],
                );
            }
            return;
        }

        store.markTrackClick(key, prop);
        this.setLive(audio, { [prop]: !audio[prop] });

        // The other control keeps what the code says.
        writeState({ ...code, [prop]: !audio[prop] }, !audio[prop], true);
        // Code and audio agree again for this control.
        store.setGhostProp(key, prop, undefined);
        // From the store, which the source edit may have just updated.
        store.updateOutput(key, (o) => ({ ...o, [prop]: !audio[prop] }));
    }

    /**
     * Set `output`'s mute and solo in the engine to `state`, and show the
     * gates it reports. The main meter has no gate.
     */
    setLive(output: VuMeterDef, state: Partial<TrackState>): void {
        if (output.main || output.muteModuleId == null) {
            return;
        }
        const { engine, store } = this.parts;
        const commitCount = store.commitCount;
        engine
            .setMixerMuteSolo(output.key, state.mute, state.solo)
            .then((gates) => store.setGates(gates, commitCount))
            .catch(() => {});
    }

    /**
     * Set in the engine the mute and solo of each track in `committed` whose
     * kept click differs from `incoming` (the patch that just applied). The
     * engine already applies a click made while a patch compiled or waited,
     * so this only refreshes the gates the mixer shows, which can depend on
     * another track's mute, solo or presence in the incoming patch.
     */
    reconcileGates(incoming: VuMeterDef[], committed: VuMeterDef[]): void {
        const before = new Map(incoming.map((o) => [o.key, o]));
        for (const output of committed) {
            const from = before.get(output.key);
            if (
                from &&
                (from.mute !== output.mute || from.solo !== output.solo)
            ) {
                this.setLive(output, {
                    mute: output.mute,
                    solo: output.isBus ? undefined : output.solo,
                });
            }
        }
    }
}
