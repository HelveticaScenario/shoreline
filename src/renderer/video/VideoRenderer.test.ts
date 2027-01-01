// @vitest-environment jsdom
import type { VideoMixState } from '@modular/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
    CompiledVideoShader,
    VideoCvSample,
    VideoPreviewFrame,
    VideoPull,
    VideoRestart,
} from '../../shared/video/videoGraph';
import {
    DEFAULT_LEVELS,
    stripState,
} from '../../shared/video/__tests__/stripState';
import { VIDEO_MAIN_KEY } from '../../shared/video/videoMix';

const gpu = vi.hoisted(() => ({
    builds: [] as {
        resolve: (program: unknown) => void;
    }[],
    previewFrame: null as
        ((frame: VideoPreviewFrame, drawnBy: unknown) => void) | null,
    /** The program that drew each batch of previews read back. */
    delivered: [] as unknown[],
    /** What the audio inputs forget on the next reset. */
    forgotten: [] as number[],
    /** Each push of samples into the audio inputs, by tap. */
    pushed: [] as number[][],
    /** The layers each frame laid over one another. */
    stacks: [] as number[][],
    /** The layers drawn into the cells of the strips, by each frame that drew them. */
    cells: [] as number[][],
    /** Audio input and scope trail clears. */
    clears: 0,
    trailClears: 0,
    /** Source lifecycle events recorded in order (`sync` / `restart`). */
    sourceEvents: [] as string[],
    /** Playback time each source reports, by source index. */
    sourceTimes: new Map<number, number>(),
    /** Where the playlist's picture is, or null before it has one. */
    playlist: null as { file: number; seconds: number; speed: number } | null,
}));

vi.mock('./VideoProgram', () => ({
    VideoProgram: {
        build: () =>
            new Promise((resolve) => {
                gpu.builds.push({ resolve });
            }),
    },
}));
vi.mock('./SourceTextures', () => ({
    SourceTextures: class {
        sync() {
            gpu.sourceEvents.push('sync');
        }
        update() {}
        playlistPosition() {
            return gpu.playlist;
        }
        currentTime(index: number) {
            return gpu.sourceTimes.get(index) ?? null;
        }
        restart() {
            gpu.sourceEvents.push('restart');
        }
        pause() {}
        destroy() {}
    },
}));
vi.mock('./ScopeBeams', () => ({
    ScopeBeams: class {
        sync() {}
        resize() {}
        draw() {}
        clearTrails() {
            gpu.trailClears++;
        }
        destroy() {}
    },
}));
vi.mock('./FrameStore', () => ({
    FrameStore: class {
        parity = 0;
        sync() {}
        resize() {}
        flip() {}
        destroy() {}
    },
}));
vi.mock('./LayerTextures', () => ({
    LayerTextures: class {
        view: object | null = null;
        resize(_size: unknown, count: number) {
            this.view = count > 0 ? {} : null;
        }
        layer() {
            return {};
        }
        destroy() {}
    },
}));
vi.mock('./Compositor', () => ({
    Compositor: class {
        setMix(looks: { shown: number }[]) {
            gpu.stacks.push(
                looks.flatMap(({ shown }, index) => (shown > 0 ? [index] : [])),
            );
        }
        show() {}
        fill(
            _encoder: unknown,
            _view: unknown,
            _layers: unknown,
            cells: { layer: number }[],
        ) {
            gpu.cells.push(cells.map(({ layer }) => layer));
        }
        destroy() {}
    },
}));
vi.mock('./PipelineCache', () => ({
    PipelineCache: class {
        keep() {}
    },
}));
vi.mock('./AudioInputs', () => ({
    AudioInputs: class {
        history = {};
        reset() {
            return gpu.forgotten;
        }
        push(chunks: { tap: number }[]) {
            gpu.pushed.push(chunks.map(({ tap }) => tap));
        }
        clear() {
            gpu.clears++;
        }
        advance() {}
        ready() {
            return true;
        }
        update() {}
        destroy() {}
    },
}));
vi.mock('./PreviewCapture', () => ({
    previewSize: () => ({ height: 1, width: 1 }),
    PreviewCapture: class {
        constructor(
            _device: unknown,
            onFrame: (frame: VideoPreviewFrame, drawnBy: unknown) => void,
        ) {
            gpu.previewFrame = onFrame;
        }
        draw() {
            return [0];
        }
        deliver(indices: number[], drawnBy: unknown) {
            if (indices.length > 0) gpu.delivered.push(drawnBy);
        }
        resize() {}
        destroy() {}
    },
}));

const { VideoRenderer } = await import('./VideoRenderer');
const { mixerFrames } = await import('./mixerFrames');
const { stripPictures } = await import('./stripPictures');

/** A built shader that records the controls set on it. */
function fakeProgram(
    previews: { cv?: VideoCvSample; pass?: object | null }[] = [],
) {
    return {
        delays: null,
        destroy: vi.fn(),
        drawOrder: [0],
        draws: true,
        errors: [] as string[],
        groupsRead: new Map(),
        hasOutput: true,
        histories: [],
        main: null,
        mainSignal: undefined,
        mixRead: false,
        keptFrames: [],
        namesKept: new Set<string>(),
        namesRead: new Map(),
        ownKept: new Set<string>(),
        picturesRead: new Set<number>(),
        picturesUsed: new Set([0]),
        pipelines: [],
        playheads: [] as { id: string; source: number }[],
        sounds: [] as { id: string; source: number }[],
        previews,
        sampledSourceCount: 0,
        scopes: [],
        setControl: vi.fn(),
        slotValues: new Float32Array(8),
        sources: [],
        tapSlots: [],
        tapStamps: undefined as number[] | undefined,
        tracks: [
            {
                key: 'pic',
                pass: {
                    delays: [] as string[],
                    draw: vi.fn(),
                    groupMixes: [] as number[],
                    reads: [] as string[],
                },
                picture: 0,
                signals: {},
            },
        ],
        writeUniforms: vi.fn(),
    };
}

function fakeDevice() {
    const listeners = new Map<string, (event: unknown) => void>();
    let lose: (info: { message: string; reason: string }) => void = () =>
        undefined;
    const device = {
        addEventListener: (type: string, listener: (event: unknown) => void) =>
            listeners.set(type, listener),
        createCommandEncoder: vi.fn(() => ({
            beginRenderPass: () => ({ end() {} }),
            finish: () => ({}),
        })),
        createSampler: () => ({}),
        destroy: vi.fn(),
        limits: { maxTextureDimension2D: 8192 },
        lost: new Promise((resolve) => {
            lose = resolve;
        }),
        queue: { submit: vi.fn(), writeBuffer() {} },
    };
    return {
        device,
        emit: (type: string, event: unknown) => listeners.get(type)?.(event),
        lose: (message: string) => lose({ message, reason: 'unknown' }),
    };
}

const shader = {} as CompiledVideoShader;
/** Update `updateId`'s mix, with its track `pic` muted or not. */
const mixOf = (updateId: number, muted = false): VideoMixState => ({
    strips: [stripState('pic', { readable: !muted, shown: !muted })],
    updateId,
});
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('VideoRenderer', () => {
    let nextFrame: (() => void) | null;
    let gpuDevice: ReturnType<typeof fakeDevice>;
    let engine: VideoPull;
    let canvas: HTMLCanvasElement;

    beforeEach(() => {
        gpu.builds = [];
        gpu.delivered = [];
        gpu.forgotten = [];
        gpu.pushed = [];
        gpu.stacks = [];
        gpu.cells = [];
        gpu.clears = 0;
        gpu.trailClears = 0;
        gpu.sourceEvents = [];
        gpu.sourceTimes = new Map();
        gpu.playlist = null;
        nextFrame = null;
        engine = { applied: 0, cancelled: 0, running: true, taps: [] };
        gpuDevice = fakeDevice();
        vi.stubGlobal('requestAnimationFrame', (callback: () => void) => {
            nextFrame = callback;
            return 1;
        });
        vi.stubGlobal('GPUOutOfMemoryError', class extends Error {});
        vi.stubGlobal('cancelAnimationFrame', () => {
            nextFrame = null;
        });
        Object.defineProperty(navigator, 'gpu', {
            configurable: true,
            value: {
                getPreferredCanvasFormat: () => 'bgra8unorm',
                requestAdapter: async () => ({
                    limits: { maxColorAttachmentBytesPerSample: 64 },
                    requestDevice: async () => gpuDevice.device,
                }),
            },
        });
        canvas = document.createElement('canvas');
        canvas.getContext = (() => ({
            configure() {},
            getCurrentTexture: () => ({ createView: () => ({}) }),
        })) as never;
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    async function makeRenderer() {
        const renderer = await VideoRenderer.create(
            canvas,
            new AbortController().signal,
        );
        renderer.setPullSource(async () => ({ ...engine }));
        return renderer;
    }

    /** Draws one frame and lets its request to the engine come back. */
    async function frame() {
        nextFrame?.();
        await settle();
    }

    /** Builds `program` for `updateId` and lets the engine apply it. */
    async function goLive(
        renderer: Awaited<ReturnType<typeof makeRenderer>>,
        program: ReturnType<typeof fakeProgram>,
        updateId: number,
        mix = mixOf(updateId),
    ) {
        const built = renderer.setShader({ mix, shader, updateId });
        gpu.builds.at(-1)?.resolve(program);
        await built;
        engine.applied = updateId;
        await frame();
    }

    it('returns no errors for a build that a newer update superseded', async () => {
        const renderer = await makeRenderer();
        const stale = renderer.setShader({ mix: null, shader, updateId: 1 });
        const current = renderer.setShader({ mix: null, shader, updateId: 2 });
        gpu.builds[0].resolve({
            ...fakeProgram(),
            errors: ['the picture: stale error'],
        });
        gpu.builds[1].resolve(fakeProgram());
        await expect(stale).resolves.toEqual({ current: false, errors: [] });
        await expect(current).resolves.toEqual({ current: true, errors: [] });
    });

    it('keeps the live shader until an update without a valid picture applies, then clears it', async () => {
        const renderer = await makeRenderer();
        const live = vi.fn();
        renderer.setLiveSink(live);
        const first = fakeProgram();
        await goLive(renderer, first, 1);
        expect(live).toHaveBeenLastCalledWith(true);

        const failed = renderer.setShader({ mix: null, shader, updateId: 2 });
        gpu.builds[1].resolve({
            ...fakeProgram(),
            draws: false,
            errors: ['the picture: bad wgsl'],
            hasOutput: false,
            tracks: [],
        });
        await expect(failed).resolves.toEqual({
            current: true,
            errors: ['the picture: bad wgsl'],
        });
        await frame();
        expect(first.destroy).not.toHaveBeenCalled();

        engine.applied = 2;
        await frame();
        expect(first.destroy).toHaveBeenCalled();
        expect(live).toHaveBeenLastCalledWith(false);
    });

    it('sets a control in the live shader and in the one waiting to replace it', async () => {
        const renderer = await makeRenderer();
        const live = fakeProgram();
        await goLive(renderer, live, 1);
        const waiting = fakeProgram();
        const built = renderer.setShader({ mix: null, shader, updateId: 2 });
        gpu.builds[1].resolve(waiting);
        await built;

        renderer.setControl('knob', 0.25);
        expect(live.setControl).toHaveBeenCalledWith('knob', 0.25);
        expect(waiting.setControl).toHaveBeenCalledWith('knob', 0.25);
    });

    it('gives a shader still being built the controls set meanwhile when it goes live', async () => {
        const renderer = await makeRenderer();
        await goLive(renderer, fakeProgram(), 1);
        const next = fakeProgram();
        const built = renderer.setShader({ mix: null, shader, updateId: 2 });
        renderer.setControl('knob', 0.5);
        gpu.builds[1].resolve(next);
        await built;
        engine.applied = 2;
        await frame();
        expect(next.setControl).toHaveBeenCalledWith('knob', 0.5);
    });

    it('drops a preview frame that a program no longer live drew', async () => {
        const renderer = await makeRenderer();
        const sink = vi.fn();
        renderer.setPreviewSink(sink);
        await goLive(renderer, fakeProgram([{}]), 1);
        await frame();
        await frame();
        const drawnByFirst = gpu.delivered.at(-1);
        expect(drawnByFirst).toBeDefined();

        await goLive(renderer, fakeProgram([{}]), 2);
        const preview = {
            data: new Uint8Array(4),
            height: 1,
            index: 0,
            width: 1,
        };
        gpu.previewFrame?.(preview, drawnByFirst);
        expect(sink).not.toHaveBeenCalled();

        await frame();
        await frame();
        gpu.previewFrame?.(preview, gpu.delivered.at(-1));
        expect(sink).toHaveBeenCalledWith(preview);
    });

    it('writes no region average while the engine runs a patch whose shader is not live', async () => {
        const renderer = await makeRenderer();
        const cv = vi.fn();
        renderer.setCvSink(cv);
        const live = fakeProgram([
            { cv: { id: 'cv', size: 0.5, x: 0.5, y: 0.5 } },
        ]);
        await goLive(renderer, live, 1);
        await frame();
        await frame();
        const drawnBy = gpu.delivered.at(-1);
        const region = {
            data: new Uint8Array([255, 255, 255, 255]),
            height: 1,
            index: 0,
            width: 1,
        };
        gpu.previewFrame?.(region, drawnBy);
        expect(cv).toHaveBeenCalledTimes(1);
        expect(cv).toHaveBeenCalledWith(
            [{ id: 'cv', kind: 'cv', value: 1 }],
            1,
        );

        void renderer.setShader({ mix: null, shader, updateId: 2 });
        engine.applied = 2;
        await frame();
        gpu.previewFrame?.(region, drawnBy);
        expect(cv).toHaveBeenCalledTimes(1);
    });

    it('sends each preview after a $v.toCV to its own site, and the average to its signal', async () => {
        const renderer = await makeRenderer();
        const cv = vi.fn();
        const sink = vi.fn();
        renderer.setCvSink(cv);
        renderer.setPreviewSink(sink);
        const live = fakeProgram([
            { cv: { id: 'cv', size: 0.5, x: 0.5, y: 0.5 } },
            {},
        ]);
        await goLive(renderer, live, 1);
        const pixel = (index: number) => ({
            data: new Uint8Array([255, 255, 255, 255]),
            height: 1,
            index,
            width: 1,
        });
        gpu.previewFrame?.(pixel(0), live);
        gpu.previewFrame?.(pixel(1), live);
        expect(sink.mock.calls).toEqual([[pixel(1)]]);
        expect(cv.mock.calls).toEqual([
            [[{ id: 'cv', kind: 'cv', value: 1 }], 1],
        ]);
    });

    it('keeps the picture up when only a preview was rejected', async () => {
        const renderer = await makeRenderer();
        const live = vi.fn();
        renderer.setLiveSink(live);
        const program = fakeProgram([{}]);
        program.errors = ['a preview: bad wgsl'];
        const built = renderer.setShader({
            mix: mixOf(1),
            shader,
            updateId: 1,
        });
        gpu.builds[0].resolve(program);
        await expect(built).resolves.toEqual({
            current: true,
            errors: ['a preview: bad wgsl'],
        });
        engine.applied = 1;
        await frame();
        await frame();
        expect(live).toHaveBeenLastCalledWith(true);
        expect(gpu.stacks.at(-1)).toEqual([0]);
    });

    it('clears the panel of a rejected preview, and no other', async () => {
        const renderer = await makeRenderer();
        const sink = vi.fn();
        renderer.setPreviewSink(sink);
        const cv = { id: 'cv', size: 0.5, x: 0.5, y: 0.5 };
        await goLive(
            renderer,
            fakeProgram([{ pass: {} }, { pass: null }, { cv, pass: null }]),
            1,
        );
        expect(sink.mock.calls).toEqual([
            [{ data: new Uint8Array(4), height: 1, index: 1, width: 1 }],
        ]);
    });

    describe('video playheads', () => {
        /** A live program tracking the playheads of sources 0 and 1, none playing yet. */
        async function playheads() {
            const renderer = await makeRenderer();
            const cv = vi.fn();
            renderer.setCvSink(cv);
            const live = fakeProgram();
            live.playheads = [
                { id: '__videoPlayhead_0', source: 0 },
                { id: '__videoPlayhead_1', source: 1 },
            ];
            await goLive(renderer, live, 1);
            return { renderer, cv };
        }

        it('publishes only the sources with a playback time', async () => {
            const { cv } = await playheads();
            gpu.sourceTimes.set(0, 1.5);
            await frame();
            expect(cv).toHaveBeenLastCalledWith(
                [{ id: '__videoPlayhead_0', kind: 'playhead', value: 1.5 }],
                1,
            );
        });

        it('publishes every playing source in one call per frame', async () => {
            const { cv } = await playheads();
            gpu.sourceTimes.set(0, 2.25);
            gpu.sourceTimes.set(1, 0.75);
            cv.mockClear();
            await frame();
            expect(cv).toHaveBeenCalledTimes(1);
            expect(cv).toHaveBeenCalledWith(
                [
                    { id: '__videoPlayhead_0', kind: 'playhead', value: 2.25 },
                    { id: '__videoPlayhead_1', kind: 'playhead', value: 0.75 },
                ],
                1,
            );
        });

        it('publishes nothing while no source has a playback time', async () => {
            const { cv } = await playheads();
            cv.mockClear();
            await frame();
            expect(cv).not.toHaveBeenCalled();
        });

        it('stops publishing while it waits for the shader of an applied update', async () => {
            const { renderer, cv } = await playheads();
            gpu.sourceTimes.set(0, 3);
            void renderer.setShader({ mix: null, shader, updateId: 2 });
            engine.applied = 2;
            await frame();
            cv.mockClear();
            await frame();
            expect(cv).not.toHaveBeenCalled();
        });

        it('stops publishing while the engine is paused and resumes when it runs', async () => {
            const { cv } = await playheads();
            gpu.sourceTimes.set(0, 3);
            engine.running = false;
            await frame();
            cv.mockClear();
            await frame();
            expect(cv).not.toHaveBeenCalled();

            engine.running = true;
            gpu.sourceTimes.set(0, 0.5);
            await frame();
            await frame();
            expect(cv).toHaveBeenLastCalledWith(
                [{ id: '__videoPlayhead_0', kind: 'playhead', value: 0.5 }],
                1,
            );
        });
    });

    it('tells a playlist its picture when the file changes, it goes back, or time passes', async () => {
        const now = vi.spyOn(Date, 'now').mockReturnValue(1000);
        const renderer = await makeRenderer();
        const cv = vi.fn();
        renderer.setCvSink(cv);
        const live = fakeProgram();
        live.sounds = [{ id: 'sound', source: 0 }];
        await goLive(renderer, live, 1);
        await frame();
        expect(cv).not.toHaveBeenCalled();

        const reports = async (at: number, file: number, seconds: number) => {
            now.mockReturnValue(at);
            gpu.playlist = { file, seconds, speed: 1 };
            cv.mockClear();
            await frame();
            return cv.mock.calls.flatMap(([values]) => values);
        };
        expect(await reports(1000, 0, 1)).toEqual([
            {
                at: 1000,
                file: 0,
                id: 'sound',
                kind: 'sound',
                seconds: 1,
                speed: 1,
            },
        ]);
        expect(await reports(1100, 0, 1.1)).toEqual([]);
        expect(await reports(1250, 0, 1.25)).toHaveLength(1);
        expect(await reports(1300, 1, 1.3)).toHaveLength(1);
        expect(await reports(1350, 1, 0)).toHaveLength(1);
        now.mockRestore();
    });

    it('skips GPU draw passes for a playhead-only program while still publishing playheads', async () => {
        const renderer = await makeRenderer();
        const cv = vi.fn();
        renderer.setCvSink(cv);
        const program = fakeProgram();
        program.draws = false;
        program.hasOutput = false;
        program.tracks = [];
        program.playheads = [{ id: '__videoPlayhead_0', source: 0 }];
        gpu.sourceTimes.set(0, 1.25);
        await goLive(renderer, program, 1);

        // First frame after activation clears the canvas once; subsequent frames skip GPU work.
        gpuDevice.device.queue.submit.mockClear();
        await frame();
        await frame();
        expect(gpuDevice.device.queue.submit).not.toHaveBeenCalled();
        expect(cv).toHaveBeenLastCalledWith(
            [{ id: '__videoPlayhead_0', kind: 'playhead', value: 1.25 }],
            1,
        );
    });

    it('defers restarting video sources until a pending shader syncs them after resume', async () => {
        const renderer = await makeRenderer();
        await goLive(renderer, fakeProgram(), 1);
        engine.running = false;
        await frame();

        gpu.sourceEvents = [];
        const built = renderer.setShader({ mix: null, shader, updateId: 2 });
        engine.running = true;
        engine.applied = 2;
        await frame();
        expect(gpu.sourceEvents).toEqual([]);

        gpu.builds.at(-1)?.resolve(fakeProgram());
        await built;
        expect(gpu.sourceEvents).toEqual(['sync', 'restart']);
    });

    it('plays video sources again after resuming into an update without video', async () => {
        const renderer = await makeRenderer();
        await goLive(renderer, fakeProgram(), 1);
        engine.running = false;
        await frame();

        gpu.sourceEvents = [];
        await renderer.setShader({ mix: null, shader: null, updateId: 2 });
        engine.running = true;
        engine.applied = 2;
        await frame();
        expect(gpu.sourceEvents).toEqual(['sync', 'restart']);
    });

    describe('audio taps across a patch update', () => {
        const samples = (...taps: number[]) =>
            taps.map((tap) => ({
                sampleRate: 48_000,
                samples: new Float32Array(1),
                head: 1,
                tap,
            }));

        it('reads every tap afresh at first, then only as asked', async () => {
            const renderer = await makeRenderer();
            const pull = vi.fn(async (_restart: VideoRestart) => ({
                ...engine,
            }));
            renderer.setPullSource(pull);
            await frame();
            await frame();
            expect(pull.mock.calls.map(([restart]) => restart)).toEqual([
                'all',
                [],
            ]);
        });

        it('reads afresh only the taps that now carry another signal', async () => {
            const renderer = await makeRenderer();
            const pull = vi.fn(async (_restart: VideoRestart) => ({
                ...engine,
            }));
            renderer.setPullSource(pull);
            await frame();
            gpu.forgotten = [3];
            await goLive(
                renderer,
                { ...fakeProgram(), tapStamps: [1, 0, 0, 5] },
                1,
            );
            await frame();
            expect(pull.mock.calls.at(-1)?.[0]).toEqual([3]);
            await frame();
            expect(pull.mock.calls.at(-1)?.[0]).toEqual([]);
        });

        it('keeps the samples that span the switch for carried taps only', async () => {
            const renderer = await makeRenderer();
            await frame();
            gpu.forgotten = [3];
            engine.taps = samples(0, 3);
            await goLive(
                renderer,
                { ...fakeProgram(), tapStamps: [1, 0, 0, 5] },
                1,
            );
            expect(gpu.pushed.at(-1)).toEqual([0]);
            await frame();
            await frame();
            expect(gpu.pushed.at(-1)).toEqual([0, 3]);
        });

        it('reads every tap afresh after a shader without stamps', async () => {
            const renderer = await makeRenderer();
            const pull = vi.fn(async (_restart: VideoRestart) => ({
                ...engine,
            }));
            renderer.setPullSource(pull);
            await frame();
            await goLive(renderer, fakeProgram(), 1);
            await frame();
            expect(pull.mock.calls.at(-1)?.[0]).toBe('all');
        });
    });

    it('starts the taps and the scope trails over when the engine plays again', async () => {
        const renderer = await makeRenderer();
        await goLive(renderer, fakeProgram(), 1);
        engine.running = false;
        await frame();
        expect(gpu.clears).toBe(0);
        engine.running = true;
        await frame();
        expect(gpu.clears).toBe(1);
        expect(gpu.trailClears).toBe(1);
    });

    it('keeps asking the engine for its state while it has nothing to draw', async () => {
        const renderer = await makeRenderer();
        const pull = vi.fn(async (_restart: VideoRestart) => ({ ...engine }));
        renderer.setPullSource(pull);
        await frame();
        await frame();
        const asked = pull.mock.calls.length;
        await frame();
        await frame();
        expect(pull.mock.calls.length).toBeGreaterThan(asked);
    });

    it("keeps the canvas within the device's largest texture, at the same aspect ratio", async () => {
        const renderer = await makeRenderer();
        renderer.setFixedSize({ height: 10_000, width: 20_000 });
        await goLive(renderer, fakeProgram(), 1);
        await frame();
        expect(canvas.width).toBe(8192);
        expect(canvas.height).toBe(4096);
    });

    it('reports a lost device and stops drawing', async () => {
        const renderer = await makeRenderer();
        const lost = vi.fn();
        renderer.setLostSink(lost);
        gpuDevice.lose('gpu process crashed');
        await settle();
        expect(lost).toHaveBeenCalledWith('gpu process crashed');
        expect(nextFrame).toBeNull();
    });

    it('reports uncaptured GPU errors through the error sink', async () => {
        const renderer = await makeRenderer();
        const errors = vi.fn();
        renderer.setErrorSink(errors);
        gpuDevice.emit('uncapturederror', {
            error: { message: 'validation failed' },
        });
        expect(errors).toHaveBeenCalledWith('validation failed');
    });

    describe('when the GPU runs out of memory', () => {
        const runOut = () => {
            gpuDevice.emit('uncapturederror', {
                error: new GPUOutOfMemoryError('allocation of 4 GB failed'),
            });
            for (const what of ['Texture', 'TextureView', 'CommandBuffer']) {
                gpuDevice.emit('uncapturederror', {
                    error: {
                        message: `[Invalid ${what}] is invalid due to a previous error.`,
                    },
                });
            }
        };

        it('says so once, without the errors that follow, and stops drawing', async () => {
            const renderer = await makeRenderer();
            const errors = vi.fn();
            const outOfMemory = vi.fn();
            renderer.setErrorSink(errors);
            renderer.setOutOfMemorySink(outOfMemory);
            await goLive(renderer, fakeProgram(), 1);
            runOut();
            expect(errors.mock.calls).toEqual([
                [
                    expect.stringMatching(
                        /more graphics memory.*Use fewer video tracks/,
                    ),
                ],
            ]);
            expect(outOfMemory.mock.calls).toEqual([[false]]);
            expect(nextFrame).toBeNull();
        });

        it('tells of a shader that was to replace the one drawn', async () => {
            const renderer = await makeRenderer();
            const outOfMemory = vi.fn();
            renderer.setOutOfMemorySink(outOfMemory);
            await goLive(renderer, fakeProgram(), 1);
            void renderer.setShader({ mix: null, shader, updateId: 2 });
            runOut();
            expect(outOfMemory.mock.calls).toEqual([[true]]);
        });
    });

    describe('the levels the mixer shows', () => {
        const withOpacity = (updateId: number, opacity: number) => ({
            mainOpacity: 1,
            strips: [
                stripState('pic', { levels: { ...DEFAULT_LEVELS, opacity } }),
            ],
            updateId,
        });
        /** The opacity of `pic` on each frame drawn while `during` runs. */
        const opacities = async (during: () => Promise<void>) => {
            const seen: (number | undefined)[] = [];
            const stop = mixerFrames.subscribe(({ values }) => {
                seen.push(values.get('pic')?.opacity);
            });
            await during();
            stop();
            return seen;
        };

        it('come with each frame while the engine runs, with those of Main', async () => {
            const renderer = await makeRenderer();
            await goLive(renderer, fakeProgram(), 1, withOpacity(1, 0.5));
            const listener = vi.fn();
            const stop = mixerFrames.subscribe(listener);
            await frame();
            expect(listener.mock.calls).toEqual([
                [
                    {
                        values: new Map<string, object>([
                            ['pic', { ...DEFAULT_LEVELS, opacity: 0.5 }],
                            [VIDEO_MAIN_KEY, { opacity: 1 }],
                        ]),
                    },
                ],
            ]);
            engine.running = false;
            await frame();
            listener.mockClear();
            await frame();
            expect(listener).not.toHaveBeenCalled();
            stop();
        });

        it('come once to a mixer opened while the engine is stopped', async () => {
            const renderer = await makeRenderer();
            await goLive(renderer, fakeProgram(), 1, withOpacity(1, 0.5));
            await frame();
            engine.running = false;
            await frame();
            const seen = await opacities(async () => {
                await frame();
                await frame();
            });
            expect(seen).toEqual([0.5]);
        });

        it("take a remote move's own time to get there", async () => {
            const clock = vi.spyOn(performance, 'now').mockReturnValue(1000);
            const renderer = await makeRenderer();
            await goLive(renderer, fakeProgram(), 1, withOpacity(1, 0));
            const seen = await opacities(async () => {
                await frame();
                renderer.setMix({
                    mixes: [withOpacity(1, 0.8)],
                    rampSeconds: 0.08,
                });
                for (const at of [1020, 1040, 1060, 1080]) {
                    clock.mockReturnValue(at);
                    await frame();
                }
            });
            clock.mockRestore();
            [0, 0.2, 0.4, 0.6, 0.8].forEach((value, k) =>
                expect(seen[k]).toBeCloseTo(value),
            );
        });
    });

    describe('muting a video track', () => {
        /** What the next frame lays over one another. */
        const nextStack = async () => {
            gpu.stacks = [];
            await frame();
            return gpu.stacks[0];
        };

        it('hides and shows it from the next frame, building nothing', async () => {
            const renderer = await makeRenderer();
            await goLive(renderer, fakeProgram(), 1);
            expect(await nextStack()).toEqual([0]);
            renderer.setMix({ mixes: [mixOf(1, true)] });
            expect(await nextStack()).toEqual([]);
            renderer.setMix({ mixes: [mixOf(1)] });
            expect(await nextStack()).toEqual([0]);
            expect(gpu.builds).toHaveLength(1);
        });

        it('leaves the live picture alone when it is muted in the waiting update', async () => {
            const renderer = await makeRenderer();
            await goLive(renderer, fakeProgram(), 1);
            const built = renderer.setShader({
                mix: mixOf(2),
                shader,
                updateId: 2,
            });
            renderer.setMix({ mixes: [mixOf(1), mixOf(2, true)] });
            gpu.builds[1].resolve(fakeProgram());
            await built;
            expect(await nextStack()).toEqual([0]);

            engine.applied = 2;
            await frame();
            expect(await nextStack()).toEqual([]);
        });

        it('keeps the first patch hidden that starts on a bar with it muted', async () => {
            engine.running = false;
            const renderer = await makeRenderer();
            await goLive(renderer, fakeProgram(), 0, mixOf(0));
            const built = renderer.setShader({
                mix: mixOf(1, true),
                shader,
                updateId: 1,
            });
            gpu.builds[1].resolve(fakeProgram());
            await built;
            engine.running = true;
            engine.applied = 1;
            await frame();
            expect(await nextStack()).toEqual([]);
        });
    });

    describe('the pictures of strips', () => {
        /** The canvas contexts made for them. */
        let contexts: { canvas: HTMLCanvasElement; unconfigure: () => void }[];
        let stops: (() => void)[];

        beforeEach(() => {
            contexts = [];
            stops = [];
            vi.spyOn(
                HTMLCanvasElement.prototype,
                'getContext',
            ).mockImplementation(function (this: HTMLCanvasElement) {
                const context = {
                    canvas: this,
                    configure() {},
                    getCurrentTexture: () => ({ createView: () => ({}) }),
                    unconfigure: vi.fn(),
                };
                contexts.push(context);
                return context as never;
            });
        });
        afterEach(() => {
            stops.forEach((stop) => stop());
            vi.restoreAllMocks();
        });

        /** Shows the strip of `key`, and returns what receives its pictures. */
        const show = (key: string) => {
            const listener = vi.fn();
            stops.push(stripPictures.subscribe(key, listener));
            return listener;
        };

        it('come with every other frame, for a muted track too, while a strip shows', async () => {
            const renderer = await makeRenderer();
            await goLive(renderer, fakeProgram(), 1, mixOf(1, true));
            for (let k = 0; k < 4; k++) await frame();
            expect(contexts).toEqual([]);
            expect(gpu.cells).toEqual([]);

            const listener = show('pic');
            for (let k = 0; k < 4; k++) await frame();
            expect(gpu.cells).toEqual([[0], [0]]);
            const [{ canvas: image, unconfigure }] = contexts;
            const cell = { height: 126, width: 224, x: 0, y: 0 };
            expect(listener.mock.calls).toEqual([
                [image, cell],
                [image, cell],
            ]);
            expect([image.width, image.height]).toEqual([224, 126]);

            stops.pop()!();
            for (let k = 0; k < 4; k++) await frame();
            expect(gpu.cells).toHaveLength(2);
            expect(unconfigure).toHaveBeenCalledOnce();
        });

        it('come once to a strip that shows while the engine is stopped', async () => {
            const renderer = await makeRenderer();
            await goLive(renderer, fakeProgram(), 1);
            await frame();
            engine.running = false;
            await frame();
            const drawn = gpu.stacks.length;
            const listener = show('pic');
            for (let k = 0; k < 3; k++) await frame();
            expect(listener).toHaveBeenCalledOnce();
            expect(gpu.cells).toEqual([[0]]);
            expect(gpu.stacks).toHaveLength(drawn);
        });

        it('are black in a patch that draws nothing', async () => {
            const renderer = await makeRenderer();
            await goLive(renderer, fakeProgram(), 1);
            await frame();
            const shown = show('pic');
            const nothing = { ...fakeProgram(), draws: false, tracks: [] };
            await goLive(renderer, nothing, 2);
            shown.mockClear();
            await frame();
            expect(shown).toHaveBeenCalledOnce();
            expect(gpu.cells.at(-1)).toEqual([]);

            const late = show('pic');
            for (let k = 0; k < 3; k++) await frame();
            expect(late).toHaveBeenCalledOnce();
            expect(gpu.cells.at(-1)).toEqual([]);
        });
    });
});
