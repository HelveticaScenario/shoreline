import type { Synthesizer } from '@modular/core';
import type { IPC_CHANNELS, IPCHandlers } from '../shared/ipcTypes';
import type { PlayedRuns } from './playedRuns';
import type { setVideoMix } from './videoBridge';

/** Makes a mute or solo click on a mixer's track in the engine, for the
 *  window to show the gates it leaves. */
export function createMuteSoloClick({
    playedRuns,
    setVideoMix: showVideoMix,
    synth,
}: {
    playedRuns: Pick<PlayedRuns, 'takesEdits'>;
    setVideoMix: typeof setVideoMix;
    synth: Pick<Synthesizer, 'setMixerMuteSolo' | 'setStoppedMuteSolo'>;
}): IPCHandlers[typeof IPC_CHANNELS.SYNTH_SET_MIXER_MUTE_SOLO] {
    return (sourceId, updateId, key, mute, solo) => {
        // Another buffer's patch can have a track of the same name.
        if (playedRuns.takesEdits(sourceId)) {
            const { gates, video } = synth.setMixerMuteSolo(key, mute, solo);
            showVideoMix({ mixes: video });
            return gates;
        }
        return updateId === undefined
            ? null
            : synth.setStoppedMuteSolo(updateId, key, mute, solo);
    };
}
