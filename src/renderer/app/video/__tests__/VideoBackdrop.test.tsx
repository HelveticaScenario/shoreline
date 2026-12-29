// @vitest-environment jsdom
import type { VideoMixState } from '@modular/core';
import { act, createElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
    CompiledVideoShader,
    VideoShaderUpdate,
} from '../../../../shared/video/videoGraph';
import type { VideoMixUpdate } from '../../../../shared/video/videoMix';
import { mount } from '../../../__tests__/mount';

const stub = vi.hoisted(() => ({
    /** Finishes making each renderer asked for. */
    made: [] as ((renderer: unknown) => void)[],
    onMix: (_update: unknown) => {},
    onShader: (_update: unknown) => {},
    /** What main answers a window that asks for the shader. */
    answer: (_update: unknown) => {},
}));
vi.mock('../../../electronAPI', () => ({
    default: {
        performanceWindow: { setOpen: async () => {} },
        video: {
            getShader: () =>
                new Promise((resolve) => {
                    stub.answer = resolve;
                }),
            onMix: (callback: typeof stub.onMix) => {
                stub.onMix = callback;
                return () => {};
            },
            onShader: (callback: typeof stub.onShader) => {
                stub.onShader = callback;
                return () => {};
            },
            onUniform: () => () => {},
        },
    },
}));
vi.mock('../../../video/VideoRenderer', () => ({
    VideoRenderer: {
        create: () => new Promise((resolve) => stub.made.push(resolve)),
    },
}));

import { performanceOutput } from '../../../video/PerformanceOutput';
import { VideoBackdrop } from '../VideoBackdrop';
import { stripState } from '../../../../shared/video/__tests__/stripState';

const shader = {} as CompiledVideoShader;
const mixOf = (updateId: number, muted: boolean): VideoMixState => ({
    strips: [stripState('pic', { readable: !muted, shown: !muted })],
    updateId,
});
const updateOf = (updateId: number): VideoShaderUpdate => ({
    mix: mixOf(updateId, false),
    shader,
    updateId,
});
const click = (...mixes: VideoMixState[]) =>
    act(async () => stub.onMix({ mixes } satisfies VideoMixUpdate));

/** Lets the window's GPU device open, and returns the renderer it draws with. */
async function openDevice() {
    let lose = () => {};
    let runOut = (_isSuperseded: boolean) => {};
    const renderer = {
        dispose: vi.fn(),
        setControl: vi.fn(),
        setCvSink() {},
        setErrorSink() {},
        setFixedSize() {},
        setFrameSink() {},
        setLiveSink() {},
        setLostSink: (sink: () => void) => {
            lose = sink;
        },
        setMix: vi.fn(),
        setOutOfMemorySink: (sink: typeof runOut) => {
            runOut = sink;
        },
        setPreviewSink() {},
        setPullSource() {},
        setShader: vi.fn(async (_update: VideoShaderUpdate) => ({
            current: true,
            errors: [],
        })),
    };
    await act(async () => stub.made.shift()!(renderer));
    return {
        lose: () => act(async () => lose()),
        renderer,
        runOut: (isSuperseded: boolean) =>
            act(async () => runOut(isSuperseded)),
    };
}

beforeEach(async () => {
    stub.made = [];
    mount(
        createElement(VideoBackdrop, {
            codeBackdropOpacity: 0,
            performanceScale: 1,
        }),
    );
    await act(async () => {});
});

it('keeps a click made while the GPU device opens', async () => {
    await act(async () => stub.onShader(updateOf(2)));
    await click(mixOf(1, false), mixOf(2, true));
    const { renderer } = await openDevice();
    expect(renderer.setShader.mock.calls).toEqual([
        [{ mix: mixOf(2, true), shader, updateId: 2 }],
    ]);
});

it('keeps a click made before main answers with the shader', async () => {
    await click(mixOf(2, true));
    await act(async () => stub.answer(updateOf(2)));
    const { renderer } = await openDevice();
    expect(renderer.setShader.mock.calls[0][0].mix).toEqual(mixOf(2, true));
});

it('hands a later click to the renderer, and to the next one after the device is lost', async () => {
    await act(async () => stub.onShader(updateOf(2)));
    const first = await openDevice();
    await click(mixOf(2, true));
    expect(first.renderer.setMix.mock.calls).toEqual([
        [{ mixes: [mixOf(2, true)] }],
    ]);

    await first.lose();
    const second = await openDevice();
    expect(second.renderer.setShader.mock.calls[0][0].mix).toEqual(
        mixOf(2, true),
    );
});

describe('when the GPU runs out of memory', () => {
    /** How many renderers are being made. */
    const opening = () => stub.made.length;

    /** A window whose GPU ran out of memory drawing update 2. */
    async function exhausted(isSuperseded = false) {
        await act(async () => stub.onShader(updateOf(2)));
        const opened = await openDevice();
        await opened.runOut(isSuperseded);
        expect(opened.renderer.dispose).toHaveBeenCalledTimes(1);
    }

    it('draws again from the next shader', async () => {
        await exhausted();
        expect(opening()).toBe(0);
        await act(async () => stub.onShader(updateOf(3)));
        const { renderer } = await openDevice();
        expect(renderer.setShader.mock.calls).toEqual([[updateOf(3)]]);
    });

    it('leaves no picture in the performance window', async () => {
        const clear = vi.spyOn(performanceOutput, 'clear');
        await exhausted();
        expect(clear).toHaveBeenCalledTimes(1);
        clear.mockRestore();
    });

    it('draws the shader that was already to come', async () => {
        const clear = vi.spyOn(performanceOutput, 'clear');
        await exhausted(true);
        expect(clear).not.toHaveBeenCalled();
        clear.mockRestore();
        const { renderer } = await openDevice();
        expect(renderer.setShader.mock.calls).toEqual([[updateOf(2)]]);
    });

    it('draws again once the performance window has another size', async () => {
        const size = vi.spyOn(performanceOutput, 'size', 'get');
        size.mockReturnValue({ height: 2160, width: 3840 });
        await exhausted();
        await act(async () => performanceOutput.setScale(0.75));
        expect(opening()).toBe(0);

        size.mockReturnValue({ height: 1080, width: 1920 });
        await act(async () => performanceOutput.setScale(0.5));
        const { renderer } = await openDevice();
        expect(renderer.setShader.mock.calls).toEqual([[updateOf(2)]]);

        await act(async () => performanceOutput.setScale(1));
        expect(opening()).toBe(0);
        size.mockRestore();
    });
});

it('takes the mix that comes with a new shader', async () => {
    await act(async () => stub.onShader(updateOf(2)));
    const { renderer } = await openDevice();
    await click(mixOf(2, true));
    await act(async () => stub.onShader(updateOf(3)));
    expect(renderer.setShader.mock.calls.at(-1)).toEqual([updateOf(3)]);
});
