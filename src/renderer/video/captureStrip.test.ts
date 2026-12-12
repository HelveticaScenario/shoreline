import { describe, expect, it } from 'vitest';
import { capturePatchCenter } from '../../shared/video/captureKey';
import { drawCaptureStrip } from './captureStrip';

/** A context that records each fill as its rectangle, color and opacity. */
function recorder() {
    const fills: {
        rect: [number, number, number, number];
        style: string;
        alpha: number;
    }[] = [];
    const ctx = {
        fillStyle: '',
        globalAlpha: 1,
        fillRect(x: number, y: number, w: number, h: number) {
            fills.push({
                alpha: ctx.globalAlpha,
                rect: [x, y, w, h],
                style: ctx.fillStyle,
            });
        },
    };
    return { ctx: ctx as unknown as CanvasRenderingContext2D, fills };
}

describe('drawCaptureStrip', () => {
    it('lays the backing over the key at each patch opacity', () => {
        const { ctx, fills } = recorder();
        drawCaptureStrip(ctx, 1280, 720, '#0a0a0a', 0.75);
        const backing = fills.filter((f) => f.style === '#0a0a0a');
        expect(backing.map((f) => f.alpha)).toEqual([0, 1, 0.5, 0.75]);
        expect(fills.filter((f) => f.style === 'rgb(0, 255, 0)')).toHaveLength(
            4,
        );
        expect(ctx.globalAlpha).toBe(1);
    });

    it('puts each patch where the receiver reads it', () => {
        const { ctx, fills } = recorder();
        drawCaptureStrip(ctx, 1280, 720, '#0a0a0a', 1);
        const patches = fills.filter((f) => f.style === '#0a0a0a');
        expect(patches[0].rect).toEqual([0, 700, 20, 20]);
        (['key', 'backing', 'half', 'code'] as const).forEach((name, i) => {
            const [u, v] = capturePatchCenter(name);
            const [x, y, w, h] = patches[i].rect;
            expect(u * 1280).toBeGreaterThan(x);
            expect(u * 1280).toBeLessThan(x + w);
            // Frame coordinates rise from the bottom; the canvas's fall.
            expect((1 - v) * 720).toBeGreaterThan(y);
            expect((1 - v) * 720).toBeLessThan(y + h);
        });
    });
});
