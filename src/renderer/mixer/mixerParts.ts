import type { SetMixerMuteSolo, SetModuleParam } from '../electronAPI';
import type { MixerMeters } from './mixerMeters';
import type { MixerSourceEdits } from './mixerSourceEdits';
import type { MixerStore } from './mixerStore';

/** The engine calls the mixer's gestures make. */
export interface MixerEngine {
    setModuleParam: SetModuleParam;
    /** Sets a track's mute and solo; resolves to whether each track of the
     *  playing patch is heard, by key. */
    setMixerMuteSolo: SetMixerMuteSolo;
}

/** What a mixer gesture works on. */
export interface MixerParts {
    store: MixerStore;
    edits: MixerSourceEdits;
    meters: MixerMeters;
    engine: MixerEngine;
}
