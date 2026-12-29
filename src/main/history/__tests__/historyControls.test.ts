import { expect, it } from 'vitest';
import type { MixerControlAction } from '../../../shared/sessionTypes';
import { VIDEO_LEVELS } from '../../../shared/video/videoMix';
import { controlKeyOf } from '../historyControls';

const keyOf = (action: MixerControlAction) =>
    controlKeyOf({
        action,
        bufferPath: 'song.sl',
        kind: 'mixer',
        trackKey: 'back',
    });

it('names each control of a video track apart from the others, whatever its value', () => {
    const at = (value: number) =>
        VIDEO_LEVELS.map((level) => keyOf({ level, type: 'video', value }));
    const blend = keyOf({ type: 'blend', value: 'add' });
    expect(new Set([...at(0), blend])).toHaveLength(VIDEO_LEVELS.length + 1);
    expect(at(1)).toEqual(at(0));
    expect(keyOf({ type: 'blend', value: null })).toBe(blend);
});
