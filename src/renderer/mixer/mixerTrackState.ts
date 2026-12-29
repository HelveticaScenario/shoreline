import { computeTrackStateEdit, type TrackState } from '@shoreline/lang';
import type { MixerParts } from './mixerParts';
import type { MixerStrip } from './mixerStore';

/** The mute and solo buttons of the mixer's tracks, of sound and of picture. */
export class MixerTrackState {
    /** The engine's id of the patch the mixers show, which a click names so
     *  that the engine finds that patch once it is stopped. */
    private updateId: number | undefined;

    constructor(private readonly parts: MixerParts) {}

    /** Take over the patch of update `updateId`. */
    setUpdate(updateId: number | undefined): void {
        this.updateId = updateId;
    }

    /**
     * A click on a track's mute or solo. The two toggle on their own, and a
     * soloed track plays whether or not it is muted. A plain click sets the
     * track's flags in the engine, which decides from every track's which are
     * heard and shown, and rewrites the track's label prefix, with no patch
     * re-eval. A code-only click edits the source alone: the patch keeps
     * playing as it is and the button's outer (code) section ghosts until a
     * patch update applies it.
     */
    toggle(key: string, prop: 'mute' | 'solo', codeOnly: boolean): void {
        const { store, edits } = this.parts;
        const playing = store.strip(key);
        if (!playing || !this.canSet(key, prop)) {
            return;
        }
        // What the code says, which a code-only click may have set apart from
        // what plays.
        const ghost = store.ghost(key);
        const code: TrackState = {
            mute: ghost?.mute ?? playing.mute,
            solo: ghost?.solo ?? playing.solo,
        };
        const writeState = (value: boolean, isPlaying: boolean) =>
            edits.apply(
                key,
                (source, anchor, name, _style) =>
                    computeTrackStateEdit(source, anchor, name, {
                        ...code,
                        [prop]: value,
                    }),
                { prop, type: 'state', value },
                isPlaying,
            );

        if (codeOnly) {
            const value = !code[prop];
            if (writeState(value, false)) {
                store.setGhostProp(
                    key,
                    prop,
                    value === playing[prop] ? undefined : value,
                );
            }
            return;
        }

        const value = !playing[prop];
        this.play(key, prop, value);
        // The other control keeps what the code says.
        writeState(value, true);
    }

    /**
     * Set the mute or solo of track `key` in the engine and show it, leaving
     * the source alone. Code and engine then agree for that control.
     */
    play(key: string, prop: 'mute' | 'solo', value: boolean): void {
        const { store } = this.parts;
        if (!store.strip(key) || !this.canSet(key, prop)) {
            return;
        }
        store.markTrackClick(key, prop);
        this.setLive(key, { [prop]: value });
        store.setGhostProp(key, prop, undefined);
        store.setTrackState(key, prop, value);
    }

    /**
     * Set in the engine the mute and solo of each track in `committed` whose
     * kept click differs from `incoming` (the patch that just applied). The
     * engine already applies a click made while a patch compiled or waited,
     * so this only refreshes the gates the mixer shows, which can depend on
     * another track's mute, solo or presence in the incoming patch.
     */
    reconcileGates(
        incoming: readonly MixerStrip[],
        committed: readonly MixerStrip[],
    ): void {
        const before = new Map(incoming.map((strip) => [strip.key, strip]));
        for (const { key, mute, solo } of committed) {
            const from = before.get(key);
            if (from && (from.mute !== mute || from.solo !== solo)) {
                this.setLive(key, {
                    mute,
                    solo: this.canSet(key, 'solo') ? solo : undefined,
                });
            }
        }
    }

    /** Whether track `key` has the control `prop`: a Main strip has neither,
     *  and a bus has no solo. */
    private canSet(key: string, prop: 'mute' | 'solo'): boolean {
        const { store } = this.parts;
        return (
            !store.strip(key)?.main &&
            !(prop === 'solo' && store.output(key)?.isBus)
        );
    }

    /** Set track `key`'s mute and solo in the engine to `state`, and show the
     *  gates it reports. */
    private setLive(key: string, state: Partial<TrackState>): void {
        const { engine, store } = this.parts;
        const commitCount = store.commitCount;
        engine
            .setMixerMuteSolo(this.updateId, key, state.mute, state.solo)
            .then((gates) => gates && store.setGates(gates, commitCount))
            .catch(() => {});
    }
}
