import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { drawPianoroll, type RollColors } from './drawPianoroll';
import { rulerBars } from './pianorollChrome';
import type { RollFrame } from './pianorollFrame';

const COLORS: RollColors = {
    accent: '#4ec9b0',
    barLine: '#2a2a2a',
    blackKey: '#111111',
    line: '#222222',
    trace: '#ffffff',
};

function makeFrame(overrides: Partial<RollFrame> = {}): RollFrame {
    return {
        barLabel: (bar) => String(bar + 1),
        barPeriod: null,
        chords: [],
        current: null,
        from: 0,
        high: 12,
        length: 150,
        low: -12,
        notes: [],
        playhead: null,
        trace: [],
        ...overrides,
    };
}

describe('drawPianoroll', () => {
    beforeEach(() => {
        vi.stubGlobal('window', { devicePixelRatio: 1 });
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    test('no-ops on zero-dimension canvases or non-positive lengths', () => {
        const fillRect = vi.fn();
        const clearRect = vi.fn();
        const ctx = {
            clearRect,
            fillRect,
            fillStyle: '',
            globalAlpha: 1,
            lineWidth: 1,
            setLineDash: () => {},
            strokeRect: () => {},
            strokeStyle: '',
        };
        const canvas = {
            getContext: () => ctx,
            height: 0,
            width: 0,
        } as unknown as HTMLCanvasElement;

        drawPianoroll(canvas, makeFrame(), {
            beatsPerBar: 4,
            color: 'single',
            colors: COLORS,
        });
        expect(clearRect).not.toHaveBeenCalled();
        expect(fillRect).not.toHaveBeenCalled();

        canvas.width = 400;
        canvas.height = 160;
        drawPianoroll(canvas, makeFrame({ length: 0 }), {
            beatsPerBar: 4,
            color: 'single',
            colors: COLORS,
        });
        expect(clearRect).not.toHaveBeenCalled();
        expect(fillRect).not.toHaveBeenCalled();
    });

    test('thinned bar lines align with every ruler tick', () => {
        for (const [width, length, barPeriod] of [
            [400, 150, null],
            [400, 200, 5],
            [400, 200, 1024],
        ] as const) {
            const barLineXs = new Set<number>();
            const ctx = {
                clearRect: () => {},
                fillRect: (x: number, y: number, w: number, h: number) => {
                    if (y === 0 && w === 1 && h === 160) {
                        barLineXs.add(x);
                    }
                },
                fillStyle: '',
                globalAlpha: 1,
                lineWidth: 1,
                setLineDash: () => {},
                strokeRect: () => {},
                strokeStyle: '',
            };
            const canvas = {
                getContext: () => ctx,
                height: 160,
                width,
            } as unknown as HTMLCanvasElement;
            const frame = makeFrame({ barPeriod, from: 0, length });
            drawPianoroll(canvas, frame, {
                beatsPerBar: 4,
                color: 'single',
                colors: COLORS,
            });
            const barWidth = width / length;
            for (const bar of rulerBars(0, width, barPeriod, barWidth)) {
                expect(barLineXs.has(Math.round(bar * barWidth))).toBe(true);
            }
        }
    });
});
