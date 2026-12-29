import type {
    SetMixerMuteSolo,
    SetModuleParam,
    SetVideoStrip,
} from '../electronAPI';
import type { MixerMeters } from './mixerMeters';
import type { MixerSourceEdits } from './mixerSourceEdits';
import type { MixerStore } from './mixerStore';

/** The engine calls the mixer's gestures make. */
export interface MixerEngine {
    setModuleParam: SetModuleParam;
    /** Sets a track's mute and solo in the patch that the mixers show as
     *  update `updateId`; resolves to whether each of its tracks is heard or
     *  shown, by key, or would be if it is stopped. Resolves to null when
     *  another patch has taken over. */
    setMixerMuteSolo: SetMixerMuteSolo;
    /** Moves the blend and levels of a video track, or the opacity of the
     *  finished screen when its key is null. */
    setVideoStrip: SetVideoStrip;
}

/** What a mixer gesture works on. */
export interface MixerParts {
    store: MixerStore;
    edits: MixerSourceEdits;
    meters: MixerMeters;
    engine: MixerEngine;
}
