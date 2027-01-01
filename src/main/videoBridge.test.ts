import type { VideoMixState } from '@modular/core';
import { describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS } from '../shared/ipcTypes';
import type { CompiledVideoShader } from '../shared/video/videoGraph';
import { stripState } from '../shared/video/__tests__/stripState';

const shader = {} as CompiledVideoShader;

/** The bridge with none of the state an earlier test left behind. */
async function freshBridge() {
    vi.resetModules();
    return await import('./videoBridge');
}

const shaderReadingTap = (tap: number) =>
    ({
        histories: [],
        uniforms: [{ kind: 'tap', slot: 0, tap, value: 0 }],
    }) as never;

const window = () => ({ isDestroyed: () => false, send: vi.fn() });

describe('pictureReport', () => {
    it('moves the position on by the time the report took, at the speed', async () => {
        const { pictureReport } = await freshBridge();
        const report = {
            at: 1000,
            file: 2,
            id: 'm',
            kind: 'sound' as const,
            seconds: 3,
            speed: 0.5,
        };
        expect(pictureReport(report, 1100)).toEqual([
            { op: 'set', path: ['pictureReport'], value: 1000 },
            { op: 'set', path: ['pictureFile'], value: 2 },
            { op: 'set', path: ['pictureSeconds'], value: 3.05 },
        ]);
        expect(pictureReport(report, 900)[2]).toMatchObject({ value: 3 });
    });
});

describe('isLiveVideoUpdate', () => {
    it('accepts CV updates only for the shader currently live on the engine', async () => {
        const bridge = await freshBridge();
        bridge.updateVideoShader(shader, 1, null);
        expect(bridge.isLiveVideoUpdate(1, 0)).toBe(false);
        expect(bridge.isLiveVideoUpdate(1, 1)).toBe(true);

        // A quantized update is queued; the older shader stays live until the engine applies update 2.
        bridge.updateVideoShader(shader, 2, null);
        expect(bridge.isLiveVideoUpdate(1, 1)).toBe(true);
        expect(bridge.isLiveVideoUpdate(2, 1)).toBe(false);

        // Once the engine applies update 2, stale update 1 frames are dropped.
        expect(bridge.isLiveVideoUpdate(1, 2)).toBe(false);
        expect(bridge.isLiveVideoUpdate(2, 2)).toBe(true);
    });

    it('drops CV updates once a null shader replaces the live one', async () => {
        const bridge = await freshBridge();
        bridge.updateVideoShader(shader, 1, null);
        expect(bridge.isLiveVideoUpdate(1, 1)).toBe(true);

        bridge.updateVideoShader(null, 2, null);
        expect(bridge.isLiveVideoUpdate(1, 2)).toBe(false);
    });

    it('tracks the latest shader when engine update numbering restarts', async () => {
        const bridge = await freshBridge();
        bridge.updateVideoShader(shader, 5, null);
        expect(bridge.isLiveVideoUpdate(5, 5)).toBe(true);

        bridge.updateVideoShader(shader, 6, null);
        // Engine restarted with applied < lastApplied.
        expect(bridge.isLiveVideoUpdate(5, 1)).toBe(false);
        expect(bridge.isLiveVideoUpdate(6, 1)).toBe(true);
    });
});

describe('pullVideo', () => {
    it('reports stopped, with no samples, before an engine is attached', async () => {
        const bridge = await freshBridge();
        expect(bridge.pullVideo()).toEqual({
            applied: 0,
            cancelled: 0,
            running: false,
            taps: [],
        });
    });

    it('reports stopped and reads nothing while the engine is stopped', async () => {
        const bridge = await freshBridge();
        const read = vi.fn(() => ({
            head: 2,
            samples: Float32Array.of(0.5, 0.25),
        }));
        let stopped = true;
        bridge.setVideoTapSource({
            isStopped: () => stopped,
            read,
            updates: () => ({ applied: 1, cancelled: 0 }),
            sampleRate: () => 48000,
        });
        bridge.setVideoTarget(() => null);
        bridge.updateVideoShader(shaderReadingTap(0), 1, null);

        expect(bridge.pullVideo()).toEqual({
            applied: 1,
            cancelled: 0,
            running: false,
            taps: [],
        });
        expect(read).not.toHaveBeenCalled();

        stopped = false;
        const pulled = bridge.pullVideo();
        expect(pulled.running).toBe(true);
        expect(pulled.taps).toHaveLength(1);
        expect(pulled.taps[0].tap).toBe(0);
        expect(pulled.taps[0].sampleRate).toBe(48000);
        expect(Array.from(pulled.taps[0].samples)).toEqual([0.5, 0.25]);
    });

    it('is running with no samples when the shader reads no audio', async () => {
        const bridge = await freshBridge();
        bridge.setVideoTapSource({
            isStopped: () => false,
            read: () => ({ head: 0, samples: Float32Array.of() }),
            updates: () => ({ applied: 1, cancelled: 0 }),
            sampleRate: () => 48000,
        });
        bridge.updateVideoShader(
            { histories: [], uniforms: [] } as never,
            1,
            null,
        );
        expect(bridge.pullVideo()).toEqual({
            applied: 1,
            cancelled: 0,
            running: true,
            taps: [],
        });
    });
});

describe('across patch updates', () => {
    const tapsRead = (read: ReturnType<typeof vi.fn>) =>
        read.mock.calls.map(([tap]) => tap as number).sort((a, b) => a - b);

    it('serves the taps of the live shader while the renderer may still draw it', async () => {
        const bridge = await freshBridge();
        const read = vi.fn((_tap: number, _since?: number) => ({
            head: 1,
            samples: Float32Array.of(0.5),
        }));
        bridge.setVideoTapSource({
            isStopped: () => false,
            read,
            sampleRate: () => 48000,
            updates: () => ({ applied: 1, cancelled: 0 }),
        });
        bridge.setVideoTarget(() => null);
        bridge.updateVideoShader(shaderReadingTap(0), 1, null);
        bridge.pullVideo('all');
        bridge.updateVideoShader(shaderReadingTap(3), 2, null);

        read.mockClear();
        bridge.pullVideo('all');
        expect(tapsRead(read)).toEqual([0, 3]);
    });

    it('keeps serving the live shader when a queued update is submitted again before it applies', async () => {
        const bridge = await freshBridge();
        const read = vi.fn((_tap: number, _since?: number) => ({
            head: 1,
            samples: Float32Array.of(0.5),
        }));
        let applied = 10;
        bridge.setVideoTapSource({
            isStopped: () => false,
            read,
            sampleRate: () => 48000,
            updates: () => ({ applied, cancelled: 0 }),
        });
        bridge.setVideoTarget(() => null);
        bridge.updateVideoShader(shaderReadingTap(1), 10, null);
        bridge.pullVideo('all');
        bridge.updateVideoShader(shaderReadingTap(2), 11, null);
        bridge.updateVideoShader(shaderReadingTap(3), 12, null);

        read.mockClear();
        bridge.pullVideo('all');
        expect(tapsRead(read)).toEqual([1, 3]);

        applied = 12;
        bridge.pullVideo('all');
        read.mockClear();
        bridge.pullVideo('all');
        expect(tapsRead(read)).toEqual([3]);
    });

    it('reads which update the engine has applied after the samples, not before', async () => {
        const bridge = await freshBridge();
        const order: string[] = [];
        bridge.setVideoTapSource({
            isStopped: () => false,
            read: () => {
                order.push('read');
                return { head: 1, samples: Float32Array.of(0.5) };
            },
            sampleRate: () => 48000,
            updates: () => {
                order.push('updates');
                return { applied: 2, cancelled: 0 };
            },
        });
        bridge.setVideoTarget(() => null);
        bridge.updateVideoShader(shaderReadingTap(0), 2, null);
        order.length = 0;

        bridge.pullVideo('all');
        expect(order.at(-1)).toBe('updates');
        expect(order.slice(0, -1).every((step) => step === 'read')).toBe(true);
    });
});

describe('a fresh pull', () => {
    it("restarts each tap from the engine's newest samples instead of where the last pull left off", async () => {
        const bridge = await freshBridge();
        const read = vi.fn((_tap: number, since?: number) => ({
            head: (since ?? 100) + 10,
            samples: Float32Array.of(0.1),
        }));
        bridge.setVideoTapSource({
            isStopped: () => false,
            read,
            updates: () => ({ applied: 1, cancelled: 0 }),
            sampleRate: () => 48000,
        });
        bridge.setVideoTarget(() => null);
        bridge.updateVideoShader(shaderReadingTap(0), 1, null);

        bridge.pullVideo('all');
        expect(read).toHaveBeenLastCalledWith(0, undefined);
        bridge.pullVideo();
        expect(read).toHaveBeenLastCalledWith(0, 110);

        bridge.pullVideo('all');
        expect(read).toHaveBeenLastCalledWith(0, undefined);
        bridge.pullVideo();
        expect(read).toHaveBeenLastCalledWith(0, 110);
    });
});

describe('delivery to the editor window', () => {
    it('sends each new shader to the window that draws it', async () => {
        const bridge = await freshBridge();
        const target = window();
        bridge.setVideoTarget(() => target as never);
        const drawn = { histories: [], uniforms: [] } as never;
        bridge.updateVideoShader(drawn, 7, null);
        expect(target.send).toHaveBeenCalledWith(IPC_CHANNELS.VIDEO_ON_SHADER, {
            mix: null,
            shader: drawn,
            updateId: 7,
        });
    });

    it('sends a control value to the input bound to it, and ignores other controls', async () => {
        const bridge = await freshBridge();
        const target = window();
        bridge.setVideoTarget(() => target as never);
        bridge.updateVideoShader(
            {
                histories: [],
                uniforms: [
                    {
                        kind: 'control',
                        moduleId: 'slider-1',
                        slot: 3,
                        value: 0,
                    },
                ],
            } as never,
            1,
            null,
        );
        target.send.mockClear();

        bridge.setVideoControl('slider-1', 0.75);
        expect(target.send).toHaveBeenCalledWith(
            IPC_CHANNELS.VIDEO_ON_UNIFORM,
            [{ moduleId: 'slider-1', value: 0.75 }],
        );

        target.send.mockClear();
        bridge.setVideoControl('other', 1);
        expect(target.send).not.toHaveBeenCalled();
    });

    it('sends a control that only the live shader reads while a queued shader waits', async () => {
        const bridge = await freshBridge();
        const target = window();
        bridge.setVideoTarget(() => target as never);
        bridge.setVideoTapSource({
            isStopped: () => false,
            read: () => ({ head: 0, samples: new Float32Array() }),
            sampleRate: () => 48000,
            updates: () => ({ applied: 20, cancelled: 0 }),
        });
        const live = {
            histories: [],
            uniforms: [
                { kind: 'control', moduleId: 'knob', slot: 5, value: 0 },
            ],
        };
        bridge.updateVideoShader(live as never, 20, null);
        bridge.pullVideo();
        bridge.updateVideoShader(
            { histories: [], uniforms: [] } as never,
            21,
            null,
        );
        target.send.mockClear();

        bridge.setVideoControl('knob', 0.5);
        expect(target.send).toHaveBeenCalledWith(
            IPC_CHANNELS.VIDEO_ON_UNIFORM,
            [{ moduleId: 'knob', value: 0.5 }],
        );
        expect(live.uniforms[0].value).toBe(0.5);
    });

    it('sends the video mix of a mixer edit with its ramp, and keeps it for a window that asks later', async () => {
        const bridge = await freshBridge();
        const target = window();
        bridge.setVideoTarget(() => target as never);
        const mixOf = (updateId: number, muted: boolean): VideoMixState => ({
            strips: [stripState('back', { readable: !muted, shown: !muted })],
            updateId,
        });
        bridge.updateVideoShader(shader, 3, mixOf(3, false));
        target.send.mockClear();

        const mixes = [mixOf(2, true), mixOf(3, true)];
        const update = { mixes, rampSeconds: 0.08 };
        bridge.setVideoMix(update);
        expect(target.send.mock.calls).toEqual([
            [IPC_CHANNELS.VIDEO_ON_MIX, update],
        ]);
        expect(bridge.getVideoShader()).toEqual({
            mix: mixOf(3, true),
            shader,
            updateId: 3,
        });

        // A click in a patch before the latest leaves the latest as it is.
        bridge.setVideoMix({ mixes: [mixOf(2, false)] });
        expect(bridge.getVideoShader().mix).toEqual(mixOf(3, true));
    });

    it('sends nothing for an edit that reaches no video track', async () => {
        const bridge = await freshBridge();
        const target = window();
        bridge.setVideoTarget(() => target as never);
        bridge.setVideoMix({ mixes: [] });
        expect(target.send).not.toHaveBeenCalled();
    });

    it('does nothing while there is no window to draw in', async () => {
        const bridge = await freshBridge();
        bridge.setVideoTarget(() => null);
        expect(() => bridge.updateVideoShader(null, 1, null)).not.toThrow();
    });
});
