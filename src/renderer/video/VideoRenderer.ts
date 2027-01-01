/// <reference types="@webgpu/types" />
import type { VideoMixState } from '@modular/core';
import { withinTextureLimit } from './canvasSize';
import { regionAverage } from './cvSample';
import { PicturePainter } from './PicturePainter';
import { previewSize } from './PreviewCapture';
import { ShaderGate } from './shaderGate';
import type { OpenStream } from './SourceTextures';
import { mixerFrames } from './mixerFrames';
import { stripPictures } from './stripPictures';
import { StripSheet } from './StripSheet';
import { requestVideoDevice } from './videoDevice';
import type { VideoProgram } from './VideoProgram';
import type {
    PlaylistPosition,
    VideoCvValue,
    VideoPreviewFrame,
    VideoPull,
    VideoRestart,
    VideoShaderUpdate,
} from '../../shared/video/videoGraph';
import type { VideoMixUpdate } from '../../shared/video/videoMix';

/** What became of a shader handed to {@link VideoRenderer.setShader}. */
export interface ShaderResult {
    /** False when a newer update has superseded it, and it has no effect. */
    current: boolean;
    /** Why each part of the picture that is left out was. */
    errors: readonly string[];
}

const OUT_OF_MEMORY =
    "The picture needs more graphics memory than this machine has. Use fewer video tracks, or lower the Performance Window's resolution.";

/** Longest time between reports of a playlist's picture to its sound, in milliseconds. */
const SOUND_REPORT_MS = 250;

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
    /** How the video tracks mix, by the patch update whose tracks they are. */
    private mixes = new Map<number, VideoMixState>();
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
    /** The last report each playlist's sound was sent, by its module id. */
    private readonly soundReports = new Map<
        string,
        PlaylistPosition & { at: number; program: VideoProgram }
    >();
    private readonly painter: PicturePainter;
    private readonly sheet: StripSheet;
    private errorSink: ((message: string) => void) | null = null;
    private liveSink: ((hasOutput: boolean) => void) | null = null;
    private lostSink: ((message: string) => void) | null = null;
    private outOfMemorySink: ((isSuperseded: boolean) => void) | null = null;
    private isOutOfMemory = false;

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
        this.sheet = new StripSheet(device, format);
        device.addEventListener('uncapturederror', ({ error }) => {
            // What could not be made is then used, and every use is an error.
            if (this.isOutOfMemory) return;
            if (error instanceof GPUOutOfMemoryError) this.runOut();
            else this.errorSink?.(error.message);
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
     * A pass WebGPU rejects is left out and its error returned: the picture
     * draws without that track, the screen shows as it is without the main
     * function, and only a preview whose own pass was rejected stays empty. The
     * others read transparent black from a frame delay that the pass was to
     * store.
     */
    async setShader({
        mix,
        shader,
        updateId,
    }: VideoShaderUpdate): Promise<ShaderResult> {
        const token = this.gate.request(updateId);
        this.pendingControls = new Map();
        if (mix !== null) this.setMix({ mixes: [mix] });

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
     * Sets how the video tracks mix and which show. Each state is for the
     * tracks of one patch update, so that of the update still waiting leaves
     * the picture alone until its shader goes live. The levels it changes glide
     * over `rampSeconds`, or the usual time when left out.
     */
    setMix({ mixes, rampSeconds }: VideoMixUpdate): void {
        for (const mix of mixes) {
            const before = this.mixes.get(mix.updateId);
            if (before) this.painter.ramp(before, mix, rampSeconds);
            this.mixes.set(mix.updateId, mix);
        }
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

    /**
     * Called when the GPU has no memory left for the picture, after the error
     * sink has the reason. The renderer stops drawing for good; a new one can
     * draw a smaller picture once this one is disposed of. `isSuperseded` is
     * whether another shader was already to replace the one drawn.
     */
    setOutOfMemorySink(sink: ((isSuperseded: boolean) => void) | null): void {
        this.outOfMemorySink = sink;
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

    private runOut(): void {
        this.isOutOfMemory = true;
        cancelAnimationFrame(this.frameHandle);
        this.errorSink?.(OUT_OF_MEMORY);
        this.outOfMemorySink?.(this.gate.swapping);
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
        // A request drops the one before it, so no other update waits.
        const mix = this.mixes.get(updateId);
        this.mixes = new Map(mix && [[updateId, mix]]);
        if (this.pendingSourceRestart) {
            this.pendingSourceRestart = false;
            this.painter.sources.restart();
        }
        for (const [moduleId, value] of this.pendingControls) {
            program?.setControl(moduleId, value);
        }
        if (program !== null) this.clearRejectedPreviews(program);
        this.liveSink?.(program?.hasOutput ?? false);
    }

    /**
     * Sends a transparent frame for each preview whose pass was rejected. No
     * other frame comes for it, and its panel may hold a picture an earlier
     * program drew.
     */
    private clearRejectedPreviews(program: VideoProgram): void {
        const { height, width } = previewSize(
            this.canvas.width / this.canvas.height,
        );
        program.previews.forEach(({ cv, pass }, index) => {
            if (pass !== null || cv !== undefined) return;
            const data = new Uint8Array(width * height * 4);
            this.previewSink?.({ data, height, index, width });
        });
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

    /**
     * Sends the engine each tracked video's playback position in seconds, and
     * the sound of each playlist where its picture is: when the file changes,
     * and every so often within it.
     */
    private publishPlayheads(program: VideoProgram): void {
        if (this.cvSink === null) return;
        const values: VideoCvValue[] = [];
        for (const { id, source } of program.playheads) {
            const value = this.painter.sources.currentTime(source);
            if (value !== null) {
                values.push({ id, kind: 'playhead', value });
            }
        }
        for (const { id, source } of program.sounds) {
            const position = this.painter.sources.playlistPosition(source);
            const at = Date.now();
            const sent = this.soundReports.get(id);
            if (
                position === null ||
                (sent?.program === program &&
                    sent.file === position.file &&
                    sent.seconds <= position.seconds &&
                    at - sent.at < SOUND_REPORT_MS)
            ) {
                continue;
            }
            this.soundReports.set(id, { ...position, at, program });
            values.push({ ...position, at, id, kind: 'sound' });
        }
        if (values.length > 0) this.cvSink(values, this.programUpdateId);
    }

    private setRunning(running: boolean): void {
        if (running === this.running) return;
        this.running = running;
        if (running) {
            this.soundReports.clear();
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
            if (!this.running) {
                // The mixer can open on a picture that holds still.
                if (mixerFrames.awaited) this.publishLevels();
                this.showHeldStrips();
                return;
            }
            // A frame drawn before an audio input plays would read it as zero;
            // the previous frame stays up until every input plays.
            audio.advance(now);
            if (!audio.ready(program)) return;
            this.publishPlayheads(program);
        }
        const empty = program === null || !program.draws;
        if (empty && this.cleared) {
            this.showHeldStrips();
            return;
        }
        this.fitCanvas();
        const strips = this.painter.drawsSmallPictures
            ? this.sheet.open()
            : null;
        this.painter.paint(this.context.getCurrentTexture().createView(), {
            mix: this.mixes.get(this.programUpdateId) ?? null,
            now: now / 1000,
            size: this.canvas,
            strips,
            time: (now - this.timeOriginMs) / 1000,
            withPreviews: this.previewSink !== null || this.cvSink !== null,
        });
        this.cleared = empty;
        this.frameSink?.(this.canvas);
        if (mixerFrames.wanted) this.publishLevels();
        if (strips) stripPictures.publish(strips.image, strips.cells);
    };

    /** Gives a strip that comes into view its picture on the last frame, while none is drawn. */
    private showHeldStrips(): void {
        if (!stripPictures.awaited) return;
        const strips = this.sheet.open();
        if (strips === null) return;
        this.painter.paintStrips(strips);
        stripPictures.publish(strips.image, strips.cells);
    }

    /** Tells the video mixer what each level played at on the last frame. */
    private publishLevels(): void {
        mixerFrames.publish({ values: this.painter.levels });
    }
}
