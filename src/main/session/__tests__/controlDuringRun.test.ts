import { describe, expect, it, vi } from 'vitest';
import type { SemanticControlIntent } from '../../../shared/sessionTypes';
import { HostPlaybackController } from '../hostPlayback';
import { runPlayback } from './playbackRun';
import { makeBridge } from './sessionPeerDocs';

const KICK = 'kick: $tr808.kick($`x ~ x ~`).track({ gain: 4 })';
const KICK_EDIT = 'kick: $tr808.kick($`x x x ~`).track({ gain: 4 })';
const BASS = "bass: $saw('c2').track({ gain: 4 })";

const BASS_GAIN: SemanticControlIntent = {
    action: { type: 'gain', value: 4.5 },
    bufferPath: 'main.sl',
    kind: 'mixer',
    trackKey: 'bass',
};

function controller(): HostPlaybackController {
    return new HostPlaybackController(makeBridge(), vi.fn());
}

describe('a control edit committed while a run waits to commit', () => {
    it('stays in the committed baseline and the source the run plays', () => {
        const playback = controller();
        runPlayback(playback, 'main.sl', `${KICK}\n${BASS}`, 'NextBar', 'a');

        const prepared = playback.prepareRun(
            'main.sl',
            `${KICK_EDIT}\n${BASS}`,
        );
        // Peer B settles the bass fader while the run waits on its guests.
        expect(playback.applyLiveControlToCommitted('main.sl', BASS_GAIN)).toBe(
            true,
        );
        const command = playback.finalizeRun(
            'main.sl',
            'NextBar',
            'a',
            prepared,
        );

        if (command.kind !== 'run') {
            throw new Error('expected a run command');
        }
        expect(command.source).toContain('$`x x x ~`');
        expect(command.source).toContain("$saw('c2').track({ gain: 4.5 })");
        expect(
            playback.getCommittedSlotSources('main.sl')?.get('track:bass'),
        ).toBe("bass: $saw('c2').track({ gain: 4.5 })");
        expect(playback.getLastPlayback()).toEqual(command);
    });

    it('is in a run that switches to its buffer', () => {
        const playback = controller();
        runPlayback(playback, 'b.sl', KICK, 'NextBar', 'a');
        const prepared = playback.prepareRun('main.sl', BASS);
        playback.applyLiveControlToCommitted('main.sl', BASS_GAIN);
        expect(
            playback.finalizeRun('main.sl', 'NextBar', 'a', prepared),
        ).toMatchObject({ source: BASS.replace('4', '4.5') });
    });

    it('leaves the same track of another buffer alone', () => {
        const playback = controller();
        runPlayback(playback, 'main.sl', BASS, 'NextBar', 'a');
        const prepared = playback.prepareRun('b.sl', BASS);
        playback.applyLiveControlToCommitted('main.sl', BASS_GAIN);
        expect(
            playback.finalizeRun('b.sl', 'NextBar', 'a', prepared),
        ).toMatchObject({ kind: 'run', source: BASS });
    });
});
