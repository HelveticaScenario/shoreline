import { expect, it } from 'vitest';
import {
    controlLockIdForApplyEvent,
    controlLockIdForCommitIntent,
    mixerControlLockId,
} from '../controlLockIds';
import type { MixerControlAction } from '../sessionTypes';
import { VIDEO_LEVELS } from '../video/videoMix';

it('gives each level of a video track a lock of its own, and its blend none', () => {
    const lock = (action: MixerControlAction) => {
        const move = {
            action,
            bufferPath: 'song.sl',
            kind: 'mixer',
            trackKey: 'back',
        } as const;
        const id = controlLockIdForApplyEvent(move);
        expect(controlLockIdForCommitIntent(move)).toBe(id);
        return id;
    };
    const locks = VIDEO_LEVELS.map((level) =>
        lock({ level, type: 'video', value: 0 }),
    );
    expect(locks).toEqual(
        VIDEO_LEVELS.map((level) => mixerControlLockId('back', level)),
    );
    expect(new Set(locks)).toHaveLength(VIDEO_LEVELS.length);
    expect(lock({ type: 'blend', value: 'add' })).toBeNull();
});
