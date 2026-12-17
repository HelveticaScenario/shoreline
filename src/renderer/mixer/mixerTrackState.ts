import { setValue } from '../../shared/paramOps';
import { trackGates } from '../../shared/dsl/trackGates';
import { computeTrackStateEdit, type TrackState } from '@shoreline/lang';
import type { VuMeterDef } from '../../shared/dsl/vuMeterTypes';
import type { MixerParts } from './mixerParts';

const gatesOf = (outputs: VuMeterDef[]) =>
    trackGates(outputs.filter((o) => o.muteModuleId != null));

/** The mute and solo buttons of the mixer's tracks. */
export class MixerTrackState {
    constructor(private readonly parts: MixerParts) {}

    /**
     * A click on a track's mute or solo. The two toggle on their own, and a
     * soloed track plays whether or not it is muted. A plain click
     * live-updates every mute gate whose effective value changes (solo
     * reaches across tracks and groups) and rewrites the track's label
     * prefix, with no patch re-eval. A code-only click edits the source
     * alone: the audio keeps running and the button's outer (code) section
     * ghosts until a patch update applies it.
     */
    toggle(key: string, prop: 'mute' | 'solo', codeOnly: boolean): void {
        const { store, edits, engine } = this.parts;
        const outputs = store.outputs;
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
                (source, anchor, name, _style, dialect) =>
                    computeTrackStateEdit(source, anchor, name, state, dialect),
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
        const next = outputs.map((o) =>
            o.key === key ? { ...o, [prop]: !audio[prop] } : o,
        );
        const before = gatesOf(outputs);
        const after = gatesOf(next);
        for (const output of next) {
            // The main meter has no gate.
            const { muteModuleId } = output;
            if (
                muteModuleId != null &&
                before.get(output.key) !== after.get(output.key)
            ) {
                void engine.setModuleParam(
                    muteModuleId,
                    '$signal',
                    setValue(after.get(output.key) ? 5 : 0),
                );
            }
        }

        // The other control keeps what the code says.
        writeState({ ...code, [prop]: !audio[prop] }, !audio[prop], true);
        // Code and audio agree again for this control.
        store.setGhostProp(key, prop, undefined);
        // From the store, which the source edit may have just updated.
        store.updateOutput(key, (o) => ({ ...o, [prop]: !audio[prop] }));
    }

    /**
     * Bring the engine's mute gates into line with `committed` wherever they
     * differ from `incoming` (the patch that just applied). Needed when a
     * compile-window click kept a mute or solo whose effective gate depends on
     * another track's mute, solo or presence in the incoming patch.
     */
    reconcileGates(incoming: VuMeterDef[], committed: VuMeterDef[]): void {
        const from = gatesOf(incoming);
        const to = gatesOf(committed);
        for (const output of committed) {
            const { muteModuleId } = output;
            if (
                muteModuleId != null &&
                from.get(output.key) !== to.get(output.key)
            ) {
                void this.parts.engine.setModuleParam(
                    muteModuleId,
                    '$signal',
                    setValue(to.get(output.key) ? 5 : 0),
                );
            }
        }
    }
}
