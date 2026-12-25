import { describe, expect, it, vi } from 'vitest';
import type { SemanticControlIntent } from '../../../shared/sessionTypes';
import { HostPlaybackController } from '../hostPlayback';
import { runPlayback } from './playbackRun';
import { makeBridge } from './sessionPeerDocs';

const KICK = 'kick: $tr808.kick($`x ~ x ~`).track({ gain: 4 })';
const KICK_EDIT = 'kick: $tr808.kick($`x x x ~`).track({ gain: 4 })';
const BASS = "bass: $saw('c2').track({ gain: 4 })";
const LOUDER = "bass: $saw('c2').track({ gain: 4.5 })";

const BASS_GAIN: SemanticControlIntent = {
    action: { type: 'gain', value: 4.5 },
    bufferPath: 'main.sl',
    kind: 'mixer',
    trackKey: 'bass',
};

function controller(): HostPlaybackController {
    return new HostPlaybackController(makeBridge(), vi.fn());
}

describe('a control that moves while a run is on its way', () => {
    it('keeps its value in what plays and in the run', () => {
        const playback = controller();
        runPlayback(playback, 'main.sl', `${KICK}\n${BASS}`, 'NextBar', 'a');

        const prepared = playback.prepareRun(
            'main.sl',
            `${KICK_EDIT}\n${BASS}`,
        );
        // Peer B settles the bass fader while the run waits on its guests.
        expect(playback.applyLiveControl('main.sl', BASS_GAIN)).toBe(true);
        expect(playback.playingSource('main.sl')).toBe(`${KICK}\n${LOUDER}`);
        const command = playback.finalizeRun(prepared, 'NextBar', 'a');

        expect(command).toMatchObject({ source: `${KICK_EDIT}\n${LOUDER}` });
        expect(playback.getLastPlayback()).toEqual(command);
    });
});
