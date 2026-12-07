import { describe, expect, it } from 'vitest';
import type { VideoFit } from '../../shared/video/videoGraph';
import { fittedScopeWindow } from './ScopeBeams';

/**
 * Mirrors `video_source` in `src/main/dsl/video/modules/source.ts`: given a
 * source coordinate `(sx, sy)` in `[0, 1] × [0, 1]` (left-to-right, bottom-to-top)
 * inside a picture of aspect `pictureAspect`, returns the clip-space coordinate
 * `[-1, 1] × [-1, 1]` where `$v.video` / `$v.image` places it in a frame of
 * aspect `frameAspect`.
 */
function videoClipPos(
    sx: number,
    sy: number,
    pictureAspect: number,
    frameAspect: number,
    fit: VideoFit,
): [number, number] {
    // In `video_source`: q = (p - 0.5) * scale + 0.5 => p = (q - 0.5) / scale + 0.5
    let scaleX = 1;
    let scaleY = 1;
    if (fit === 'cover') {
        if (pictureAspect > frameAspect) {
            scaleX = frameAspect / pictureAspect;
        } else {
            scaleY = pictureAspect / frameAspect;
        }
    } else if (fit === 'contain') {
        if (pictureAspect > frameAspect) {
            scaleY = pictureAspect / frameAspect;
        } else {
            scaleX = frameAspect / pictureAspect;
        }
    }
    const px = (sx - 0.5) / scaleX + 0.5;
    const py = (sy - 0.5) / scaleY + 0.5;
    return [px * 2 - 1, py * 2 - 1];
}

/**
 * Mirrors `to_square` + clip projection in `src/renderer/video/scopeShaders.ts`:
 * maps a voltage `(vx, vy)` through `[xMin, xSpan, yMin, ySpan]` into clip space
 * `[-1, 1] × [-1, 1]`.
 */
function scopeClipPos(
    vx: number,
    vy: number,
    window: [number, number, number, number],
): [number, number] {
    const [xMin, xSpan, yMin, ySpan] = window;
    const cx = ((vx - xMin) / xSpan) * 2 - 1;
    const cy = ((vy - yMin) / ySpan) * 2 - 1;
    return [cx, cy];
}

describe('fittedScopeWindow', () => {
    it('places every point at the exact same clip coordinate as $v.video', () => {
        const fits: VideoFit[] = ['cover', 'contain', 'stretch'];
        const pictureAspects = [16 / 9, 4 / 3, 1, 9 / 16, 2.35];
        const frameAspects = [16 / 9, 4 / 3, 1, 9 / 16];
        const samplePoints: [number, number][] = [
            [0, 0],
            [1, 0],
            [0, 1],
            [1, 1],
            [0.5, 0.5],
            [0.25, 0.75],
        ];

        for (const fit of fits) {
            for (const pictureAspect of pictureAspects) {
                const halfX = pictureAspect >= 1 ? 5 : 5 * pictureAspect;
                const halfY = pictureAspect >= 1 ? 5 / pictureAspect : 5;
                const xRange: [number, number] = [-halfX, halfX];
                const yRange: [number, number] = [-halfY, halfY];

                for (const frameAspect of frameAspects) {
                    const win = fittedScopeWindow(
                        xRange,
                        yRange,
                        fit,
                        frameAspect,
                    );
                    for (const [sx, sy] of samplePoints) {
                        const vx = xRange[0] + sx * (xRange[1] - xRange[0]);
                        const vy = yRange[0] + sy * (yRange[1] - yRange[0]);
                        const [scx, scy] = scopeClipPos(vx, vy, win);
                        const [vcx, vcy] = videoClipPos(
                            sx,
                            sy,
                            pictureAspect,
                            frameAspect,
                            fit,
                        );
                        expect(scx).toBeCloseTo(vcx, 6);
                        expect(scy).toBeCloseTo(vcy, 6);
                    }
                }
            }
        }
    });

    it('preserves off-center custom voltage ranges', () => {
        const win = fittedScopeWindow([0, 10], [0, 10], 'contain', 2);
        // Square 10×10 voltage box centered at (5, 5) in a 2:1 frame -> X span doubles to 20.
        expect(win).toEqual([-5, 20, 0, 10]);
    });
});
