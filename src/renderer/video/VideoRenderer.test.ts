// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
    CompiledVideoShader,
    VideoCvSample,
    VideoPreviewFrame,
    VideoPull,
    VideoRestart,
} from '../../shared/video/videoGraph';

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
    /** Audio input and scope trail clears. */
    clears: 0,
    trailClears: 0,
    /** Source lifecycle events recorded in order (`sync` / `restart`). */
    sourceEvents: [] as string[],
    /** Playback time each source reports, by source index. */
    sourceTimes: new Map<number, number>(),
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

/** A built shader that records the controls set on it. */
function fakeProgram(previews: { cv?: VideoCvSample }[] = []) {
    return {
        delays: null,
        destroy: vi.fn(),
        draws: true,
        errors: [] as string[],
        hasOutput: true,
        histories: [],
        pipelines: [],
        playheads: [] as { id: string; source: number }[],
        previews,
        sampledSourceCount: 0,
        scopes: [],
        screen: { delays: [], draw: vi.fn() } as {
            delays: string[];
            draw: () => void;
        } | null,
        setControl: vi.fn(),
        slotValues: new Float32Array(8),
        sources: [],
        storedDelays: [],
        tapSlots: [],
        tapStamps: undefined as number[] | undefined,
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
        gpu.clears = 0;
        gpu.trailClears = 0;
        gpu.sourceEvents = [];
        gpu.sourceTimes = new Map();
        nextFrame = null;
        engine = { applied: 0, cancelled: 0, running: true, taps: [] };
        gpuDevice = fakeDevice();
        vi.stubGlobal('requestAnimationFrame', (callback: () => void) => {
            nextFrame = callback;
            return 1;
        });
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
    ) {
        const built = renderer.setShader({ shader, updateId });
        gpu.builds.at(-1)?.resolve(program);
        await built;
        engine.applied = updateId;
        await frame();
    }

    it('returns no errors for a build that a newer update superseded', async () => {
        const renderer = await makeRenderer();
        const stale = renderer.setShader({ shader, updateId: 1 });
        const current = renderer.setShader({ shader, updateId: 2 });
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

        const failed = renderer.setShader({ shader, updateId: 2 });
        gpu.builds[1].resolve({
            ...fakeProgram(),
            draws: false,
            errors: ['the picture: bad wgsl'],
            hasOutput: false,
            screen: null,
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
        const built = renderer.setShader({ shader, updateId: 2 });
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
        const built = renderer.setShader({ shader, updateId: 2 });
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

        void renderer.setShader({ shader, updateId: 2 });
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
        const built = renderer.setShader({ shader, updateId: 1 });
        gpu.builds[0].resolve(program);
        await expect(built).resolves.toEqual({
            current: true,
            errors: ['a preview: bad wgsl'],
        });
        engine.applied = 1;
        await frame();
        await frame();
        expect(live).toHaveBeenLastCalledWith(true);
        expect(program.screen!.draw).toHaveBeenCalled();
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
            void renderer.setShader({ shader, updateId: 2 });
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

    it('skips GPU draw passes for a playhead-only program while still publishing playheads', async () => {
        const renderer = await makeRenderer();
        const cv = vi.fn();
        renderer.setCvSink(cv);
        const program = fakeProgram();
        program.draws = false;
        program.hasOutput = false;
        program.screen = null;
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
        const built = renderer.setShader({ shader, updateId: 2 });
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
        await renderer.setShader({ shader: null, updateId: 2 });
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
});
