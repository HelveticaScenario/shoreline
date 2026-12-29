import electronAPI, {
    type SetMixerMuteSolo,
    type SetModuleParam,
    type SetVideoStrip,
} from '../electronAPI';
import { getSlotRunState } from './slotRunState';

/**
 * Edits a module of the patch that plays in this window. Main drops the edit
 * once another buffer's patch plays, whose modules can have the same ids.
 */
export const setPlayingModuleParam: SetModuleParam = (...edit) =>
    electronAPI.synthesizer.setModuleParam(getSlotRunState().sourceId, ...edit);

/**
 * Sets a mixer track's mute and solo in the patch that plays in this window.
 * Main drops the click once another buffer's patch plays, whose tracks can
 * have the same names.
 */
export const setPlayingMuteSolo: SetMixerMuteSolo = (...click) =>
    electronAPI.synthesizer.setMixerMuteSolo(
        getSlotRunState().sourceId,
        ...click,
    );

/**
 * Moves the blend and levels of a video track, or the main opacity when its key
 * is null, in the patch that plays in this window. Main drops the move once
 * another buffer's patch plays, whose tracks can have the same names.
 */
export const setPlayingVideoStrip: SetVideoStrip = (...move) =>
    electronAPI.synthesizer.setVideoStrip(getSlotRunState().sourceId, ...move);
