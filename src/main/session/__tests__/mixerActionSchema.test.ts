import { describe, expect, it } from 'vitest';
import {
    VIDEO_BLENDS,
    VIDEO_LEVEL_RANGES,
    VIDEO_LEVELS,
} from '../../../shared/video/videoMix';
import {
    RpcControlCommitSchema,
    SessionControlApplySchema,
} from '../protocolControlSchemas';

/** Whether a peer's live `action` and its commit are both let through. */
const passes = (action: object) => {
    const event = {
        action,
        bufferPath: 'song.sl',
        kind: 'mixer',
        trackKey: 'back',
    };
    const live = SessionControlApplySchema.safeParse(event).success;
    expect(RpcControlCommitSchema.safeParse(event).success).toBe(live);
    return live;
};

describe("a peer's move of a video track", () => {
    it.each(VIDEO_LEVELS)('sets %s to either end of its range', (level) => {
        const { max, min } = VIDEO_LEVEL_RANGES[level];
        const at = (value: number | null) =>
            passes({ level, type: 'video', value });
        expect([min, max, null].map(at)).toEqual([true, true, true]);
        expect([min - 0.01, max + 0.01, NaN].map(at)).toEqual([
            false,
            false,
            false,
        ]);
    });

    it('sets no other level or blend than there are', () => {
        expect(passes({ level: 'gain', type: 'video', value: 0 })).toBe(false);
        for (const value of [...VIDEO_BLENDS, null]) {
            expect(passes({ type: 'blend', value })).toBe(true);
        }
        expect(passes({ type: 'blend', value: 'dissolve' })).toBe(false);
    });
});
