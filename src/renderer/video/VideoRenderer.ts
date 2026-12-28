/// <reference types="@webgpu/types" />
import { withinTextureLimit } from './canvasSize';
import { regionAverage } from './cvSample';
import { PicturePainter } from './PicturePainter';
import { ShaderGate } from './shaderGate';
import type { OpenStream } from './SourceTextures';
import { requestVideoDevice } from './videoDevice';
import type { VideoProgram } from './VideoProgram';
import type {
    VideoCvValue,
    VideoPreviewFrame,
    VideoPull,
    VideoRestart,
    VideoShaderUpdate,
} from '../../shared/video/videoGraph';

/** What became of a shader handed to {@link VideoRenderer.setShader}. */
export interface ShaderResult {
    /** False when a newer update has superseded it, and it has no effect. */
    current: boolean;
    /** Why each part of the picture that is left out was. */
    errors: readonly string[];
}

/**
 * Draws the patch's picture to a canvas every animation frame, in step with
 * the engine: it holds a shader until the engine applies its update, and stops
 * the picture while the engine is stopped. With no shader the canvas is
 * cleared to black.
 */
export class VideoRenderer {
    /** Patch update id the live program belongs to, stamped onto CV/playhead writes. */
    private programUpdateId = 0;
    private readonly gate = new ShaderGate<VideoProgram>();
    /** Control values received since the latest shader was requested, by module id. */
    private pendingControls = new Map<string, number>();
    /** Deferred `sources.restart()` while a shader swap is in flight, so restart uses the new loopStart. */
    private pendingSourceRestart = false;
    private frameHandle = 0;
    private pullSource: ((restart: VideoRestart) => Promise<VideoPull>) | null =
        null;
    /** Counts shader changes, so a pull begun before one is not applied after it. */
    private epoch = 0;
    /**
     * The taps the next pull reads afresh: every tap at first, then those a
     * shader change moved onto another signal.
     */
    private restart: VideoRestart = 'all';
    /** False while the engine is stopped, when the picture holds still. */
    private running = true;
    /** When the shader's time was 0: the engine's latest start. */
    private timeOriginMs = performance.now();
    /** True while a request for audio samples is waiting on the engine. */
    private pulling = false;
    /** A canvas size to hold instead of following the element's size. */
    private fixedSize: { height: number; width: number } | null = null;
    private frameSink: ((canvas: HTMLCanvasElement) => void) | null = null;
    /** True once an empty frame has been drawn, after which nothing is until a shader draws. */
    private cleared = false;
    private previewSink: ((frame: VideoPreviewFrame) => void) | null = null;
    private cvSink:
        ((values: VideoCvValue[], updateId: number) => void) | null = null;
    private readonly painter: PicturePainter;
    private errorSink: ((message: string) => void) | null = null;
    private liveSink: ((hasOutput: boolean) => void) | null = null;
    private lostSink: ((message: string) => void) | null = null;

    private constructor(
        private readonly canvas: HTMLCanvasElement,
        private readonly device: GPUDevice,
        private readonly context: GPUCanvasContext,
        format: GPUTextureFormat,
        openStream: OpenStream | undefined,
    ) {
        this.painter = new PicturePainter(device, format, {
            onError: (message) => this.errorSink?.(message),
            onPreview: (frame, drawnBy) => this.routeFrame(frame, drawnBy),
            openStream,
        });
        device.addEventListener('uncapturederror', (event) => {
            this.errorSink?.(event.error.message);
        });
        void device.lost.then((info) => {
            if (info.reason === 'destroyed') return;
            cancelAnimationFrame(this.frameHandle);
            this.lostSink?.(info.message);
        });
        this.frameHandle = requestAnimationFrame(this.frame);
    }

    /**
     * Rejects with `signal.reason` if aborted before the canvas context is
     * claimed, so a superseded creation never reconfigures a canvas that a
     * newer renderer owns.
     */
    static async create(
        canvas: HTMLCanvasElement,
        signal: AbortSignal,
        openStream?: OpenStream,
    ): Promise<VideoRenderer> {
        if (!navigator.gpu) throw new Error('WebGPU is not available');
        const adapter = await navigator.gpu.requestAdapter();
        if (adapter === null) throw new Error('No WebGPU adapter found');
        const device = await requestVideoDevice(adapter);
        if (signal.aborted) {
            device.destroy();
            throw signal.reason;
        }
        const context = canvas.getContext('webgpu');
        if (context === null) {
            throw new Error('Canvas does not support a WebGPU context');
        }
        const format = navigator.gpu.getPreferredCanvasFormat();
        context.configure({ alphaMode: 'opaque', device, format });
        return new VideoRenderer(canvas, device, context, format, openStream);
    }

    /**
     * Builds the shader of a patch update, which goes live once the engine
     * applies that update, since its taps and control slots are numbered by
     * the patch. Until then the previous shader draws, holding its last frame
     * while the build finishes after the update applies.
     *
     * A pass WebGPU rejects is left out and its error returned: without the
     * screen's the picture is black, and without a preview's only that preview
     * stays empty.
     */
    async setShader({
        shader,
        updateId,
    }: VideoShaderUpdate): Promise<ShaderResult> {
        const token = this.gate.request(updateId);
        this.pendingControls = new Map();

        const program =
            shader === null ? null : await this.painter.build(shader);
        if (!this.gate.offer(token, program)) {
            return { current: false, errors: [] };
        }
        this.settle(false);
        return { current: true, errors: program?.errors ?? [] };
    }

    /**
     * Sets the inputs bound to the control `moduleId` in the shader being
     * displayed and in the one waiting to replace it. Each finds the control
     * in its own uniform slots; a shader still being built takes the value
     * when it is ready.
     */
    setControl(moduleId: string, value: number): void {
        this.pendingControls.set(moduleId, value);
        this.painter.program?.setControl(moduleId, value);
        this.gate.waiting?.setControl(moduleId, value);
    }

    /**
     * Where the engine's state comes from: asked once per frame for whether it
     * is running and for the audio samples it has produced since. While it is
     * stopped nothing is drawn and videos pause; when it runs again, the
     * shader's time starts over from 0 and videos from their loop start.
     */
    setPullSource(
        source: ((restart: VideoRestart) => Promise<VideoPull>) | null,
    ): void {
        this.pullSource = source;
    }

    /**
     * Receives problems loading media, such as a file that will not decode,
     * and GPU errors no other path reports.
     */
    setErrorSink(sink: ((message: string) => void) | null): void {
        this.errorSink = sink;
    }

    /** Receives, each time a shader goes live, whether it draws a picture. */
    setLiveSink(sink: ((hasOutput: boolean) => void) | null): void {
        this.liveSink = sink;
    }

    /**
     * Receives the reason when the GPU device is lost. The renderer stops
     * drawing for good; a new one must be created to draw again.
     */
    setLostSink(sink: ((message: string) => void) | null): void {
        this.lostSink = sink;
    }

    /** Receives every editor preview frame; with no sinks, previews are not drawn. */
    setPreviewSink(sink: ((frame: VideoPreviewFrame) => void) | null): void {
        this.previewSink = sink;
    }

    /** Receives region averages and tracked video playheads that feed audio signals. */
    setCvSink(
        sink: ((values: VideoCvValue[], updateId: number) => void) | null,
    ): void {
        this.cvSink = sink;
    }

    /**
     * Holds the canvas at `size` pixels, whatever the element's size, so the
     * picture has another window's resolution; null follows the element again.
     */
    setFixedSize(size: { height: number; width: number } | null): void {
        this.fixedSize = size;
    }

    /** Receives the canvas right after each frame is drawn, to copy it elsewhere. */
    setFrameSink(sink: ((canvas: HTMLCanvasElement) => void) | null): void {
        this.frameSink = sink;
    }

    dispose(): void {
        cancelAnimationFrame(this.frameHandle);
        this.gate.dispose();
        this.painter.destroy();
        this.device.destroy();
    }

    /** Makes the gate's shader live if it releases one; returns whether it did. */
    private settle(force: boolean): boolean {
        const released = this.gate.settle(force);
        if (released !== undefined) {
            this.activate(released.program, released.updateId);
            return true;
        }
        if (this.pendingSourceRestart && !this.gate.swapping) {
            this.pendingSourceRestart = false;
            this.painter.sources.restart();
        }
        return false;
    }

    private activate(program: VideoProgram | null, updateId: number): void {
        const forgotten = this.painter.show(program);
        this.restart = program?.tapStamps === undefined ? 'all' : forgotten;
        this.epoch++;
        this.programUpdateId = updateId;
        if (this.pendingSourceRestart) {
            this.pendingSourceRestart = false;
            this.painter.sources.restart();
        }
        for (const [moduleId, value] of this.pendingControls) {
            program?.setControl(moduleId, value);
        }
        this.liveSink?.(program?.hasOutput ?? false);
    }

    /**
     * Sends a frame the live program drew to the CV sink or, for an editor
     * preview, the preview sink. A frame an earlier program drew is dropped:
     * its index means another preview now. While the gate holds, the engine
     * runs the next patch, so a region average is dropped rather than written
     * to that patch's signal of the same id.
     */
    private routeFrame(frame: VideoPreviewFrame, drawnBy: VideoProgram): void {
        if (drawnBy !== this.painter.program) return;
        const sample = drawnBy.previews[frame.index].cv;
        if (sample === undefined) {
            this.previewSink?.(frame);
        } else if (!this.gate.holding) {
            this.cvSink?.(
                [
                    {
                        id: sample.id,
                        kind: 'cv',
                        value: regionAverage(frame, sample),
                    },
                ],
                this.programUpdateId,
            );
        }
    }

    /** Sends each tracked video's playback position in seconds to the audio graph. */
    private publishPlayheads(program: VideoProgram): void {
        if (this.cvSink === null || program.playheads.length === 0) return;
        const values: VideoCvValue[] = [];
        for (const { id, source } of program.playheads) {
            const value = this.painter.sources.currentTime(source);
            if (value !== null) {
                values.push({ id, kind: 'playhead', value });
            }
        }
        if (values.length > 0) this.cvSink(values, this.programUpdateId);
    }

    private setRunning(running: boolean): void {
        if (running === this.running) return;
        this.running = running;
        if (running) {
            this.timeOriginMs = performance.now();
            if (this.gate.swapping) {
                this.pendingSourceRestart = true;
            } else {
                this.painter.sources.restart();
            }
            // A new start draws only what is played from now on.
            this.painter.audio.clear();
            this.painter.scopes.clearTrails();
        } else {
            this.pendingSourceRestart = false;
            this.painter.sources.pause();
        }
    }

    private fitCanvas(): void {
        const scale = window.devicePixelRatio;
        const { width, height } = withinTextureLimit(
            this.fixedSize?.width ??
                Math.max(1, Math.round(this.canvas.clientWidth * scale)),
            this.fixedSize?.height ??
                Math.max(1, Math.round(this.canvas.clientHeight * scale)),
            this.device.limits.maxTextureDimension2D,
        );
        if (this.canvas.width !== width) this.canvas.width = width;
        if (this.canvas.height !== height) this.canvas.height = height;
    }

    /**
     * Asks the engine for its state and new audio samples, unless a request
     * is already waiting.
     */
    private pull(): void {
        if (this.pullSource === null || this.pulling) return;
        this.pulling = true;
        const { epoch, restart } = this;
        this.pullSource(restart)
            .then(({ applied, cancelled, running, taps }) => {
                // These samples may span the moment the engine changed
                // patch, so only taps carrying the same signal through the
                // change keep them; the rest are read afresh.
                const carried = () =>
                    taps.filter(({ tap }) => this.carries(tap));
                if (epoch !== this.epoch) {
                    this.painter.audio.push(carried());
                    return;
                }
                if (this.restart === restart) this.restart = [];
                const restarted = this.gate.report(applied, cancelled);
                this.setRunning(running);
                if (this.settle(restarted)) {
                    this.painter.audio.push(carried());
                    return;
                }
                this.painter.audio.push(taps);
            })
            .catch(() => undefined)
            .finally(() => {
                this.pulling = false;
            });
    }

    /** Whether tap `tap` carries on unbroken, needing no fresh read. */
    private carries(tap: number): boolean {
        return this.restart !== 'all' && !this.restart.includes(tap);
    }

    private frame = (): void => {
        this.frameHandle = requestAnimationFrame(this.frame);
        // Pulled even with nothing to draw, so the engine's starts and stops
        // keep the shader's clock in step with it.
        this.pull();
        const { audio, program } = this.painter;
        if (this.gate.holding) return;
        const now = performance.now();
        if (program !== null) {
            if (!this.running) return;
            // A frame drawn before an audio input plays would read it as zero;
            // the previous frame stays up until every input plays.
            audio.advance(now);
            if (!audio.ready(program)) return;
            this.publishPlayheads(program);
        }
        const empty = program === null || !program.draws;
        if (empty && this.cleared) return;
        this.fitCanvas();
        this.painter.paint(this.context.getCurrentTexture().createView(), {
            size: this.canvas,
            time: (now - this.timeOriginMs) / 1000,
            withPreviews: this.previewSink !== null || this.cvSink !== null,
        });
        this.cleared = empty;
        this.frameSink?.(this.canvas);
    };
}
