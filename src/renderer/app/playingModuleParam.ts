import electronAPI, { type SetModuleParam } from '../electronAPI';
import { getSlotRunState } from './slotRunState';

/**
 * Edits a module of the patch that plays in this window. Main drops the edit
 * once another buffer's patch plays, whose modules can have the same ids.
 */
export const setPlayingModuleParam: SetModuleParam = (...edit) =>
    electronAPI.synthesizer.setModuleParam(getSlotRunState().sourceId, ...edit);
