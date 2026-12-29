import { describe, expect, it } from 'vitest';
import { clipFrameTimes, composeFrames, tracedClipSnippet } from './clip';

describe('clip', () => {
    it('samples a clip at its frame rate from its start', () => {
        expect(clipFrameTimes({ end: 2, fps: 2, start: 1 })).toEqual([1, 1.5]);
        expect(clipFrameTimes({ end: 1, fps: 12, start: 0 })).toHaveLength(12);
        // A clip shorter than one frame still traces one.
        expect(clipFrameTimes({ end: 0, fps: 12, start: 0 })).toEqual([0]);
    });

    it('writes one top-level group per frame, an empty one for a blank frame', () => {
        const svg = composeFrames(['M 0 0 L 1 1', ''], 4, 3, 12);
        expect(svg).toContain('viewBox="0 0 4 3" data-fps="12"');
        expect(svg).toContain(
            '<g><path d="M 0 0 L 1 1" fill="none" stroke="black"/></g>\n<g/>',
        );
    });

    it('plays the clip at normal speed', () => {
        expect(tracedClipSnippet('a.trace.svg', 8)).toContain(
            "frame: $ramp('0.125hz').range(0, 8),",
        );
        expect(tracedClipSnippet('a.trace.svg', 1 / 3)).toContain(
            "$ramp('3hz').range(0, 0.3333)",
        );
    });

    it('shows the clip on a labelled scope', () => {
        expect(tracedClipSnippet('a.trace.svg', 8)).toMatch(
            /\nbeam: \$v\.scopeXY\(pen\)$/,
        );
    });
});
