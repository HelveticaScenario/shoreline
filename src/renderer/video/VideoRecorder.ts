import { Muxer as Mp4Muxer, StreamTarget as Mp4StreamTarget } from 'mp4-muxer';
import {
    Muxer as WebmMuxer,
    StreamTarget as WebmStreamTarget,
} from 'webm-muxer';
import type { ElectronAPI } from '../../preload/preload';
import type { RecordingAudioStreamChunk } from '../../shared/ipcTypes';
import { StereoResampler } from './stereoResampler';

export type VideoContainerFormat = 'mp4' | 'webm';

export interface VideoRecordingProfile {
    container: VideoContainerFormat;
    width: number;
    height: number;
    videoCodec: string;
    muxerVideoCodec: 'avc' | 'V_VP9' | 'V_VP8';
    videoBitrate: number;
    audioCodec: string;
    muxerAudioCodec: 'aac' | 'A_OPUS';
    audioSampleRate: number;
    audioBitrate: number;
}

export interface VideoRecordingFinished {
    path: string;
    format: VideoContainerFormat;
    droppedAudioFrames: number;
}

export type VideoRecorderIO = Pick<
    ElectronAPI['recording'],
    | 'startAudioStream'
    | 'drainAudioStream'
    | 'stopAudioStream'
    | 'openVideoFile'
    | 'writeVideoFile'
    | 'closeVideoFile'
> & {
    getSampleRate(): Promise<number>;
};

export interface VideoFrameSource {
    readonly outputCanvas: HTMLCanvasElement | null;
    onComposite(listener: (canvas: HTMLCanvasElement) => void): () => void;
}

/** Max capture rate (60 fps) so high-refresh displays don't overload encoders. */
const TARGET_FPS = 60;
const MIN_FRAME_INTERVAL_MS = 1000 / TARGET_FPS;
const FRAME_DURATION_US = Math.round(MIN_FRAME_INTERVAL_MS * 1000);
/** Emit a keepalive frame if the canvas stays static so video tracks audio length. */
const STATIC_KEEPALIVE_MS = 250;
/** Audio drain & keepalive poll cadence. */
const AUDIO_POLL_MS = 25;
/** Keyframe interval in microseconds (2 seconds). */
const KEYFRAME_INTERVAL_US = 2_000_000;
/** Backpressure threshold: drop redundant video frames if encoder falls behind. */
const MAX_VIDEO_ENCODE_QUEUE = 8;
/** Flush muxer writes in 1 MiB chunks to keep IPC overhead and RAM usage low. */
const STREAM_CHUNK_SIZE = 1024 * 1024;
const AUDIO_BITRATE = 192_000;

/** Round dimensions down to even numbers >= 2 (required by H.264/VP9 4:2:0). */
export function normalizeVideoSize(
    width: number,
    height: number,
): { width: number; height: number } {
    return {
        height: Math.max(2, Math.floor(height) & ~1),
        width: Math.max(2, Math.floor(width) & ~1),
    };
}

/** Choose a clean bitrate scaled to frame area (4–20 Mbps). */
export function pickVideoBitrate(width: number, height: number): number {
    return Math.round(
        Math.min(20_000_000, Math.max(4_000_000, width * height * 6)),
    );
}

/** Candidate H.264 AVC strings sized for the frame resolution at 60 fps. */
function h264Candidates(width: number, height: number): string[] {
    const pixels = width * height;
    if (pixels > 3840 * 2160) {
        return ['avc1.64003c', 'avc1.640034', 'avc1.640033'];
    }
    if (pixels > 1920 * 1080) {
        return ['avc1.640034', 'avc1.640033', 'avc1.4d0034'];
    }
    return ['avc1.64002a', 'avc1.4d002a', 'avc1.42002a'];
}

/** Candidate VP9 codec strings sized for the frame resolution at 60 fps. */
function vp9Candidates(width: number, height: number): string[] {
    if (width * height > 1920 * 1080) {
        return ['vp09.00.51.08', 'vp09.00.50.08', 'vp09.00.41.08'];
    }
    return ['vp09.00.41.08', 'vp09.00.40.08'];
}

async function firstSupportedVideoCodec(
    candidates: string[],
    width: number,
    height: number,
    bitrate: number,
    extra?: Partial<VideoEncoderConfig>,
): Promise<string | null> {
    if (typeof VideoEncoder === 'undefined') return null;
    for (const codec of candidates) {
        try {
            const support = await VideoEncoder.isConfigSupported({
                bitrate,
                codec,
                framerate: TARGET_FPS,
                height,
                latencyMode: 'realtime',
                width,
                ...extra,
            });
            if (support.supported) return codec;
        } catch {
            // Try next candidate.
        }
    }
    return null;
}

async function firstSupportedAudioRate(
    codec: string,
    preferredRates: number[],
): Promise<number | null> {
    if (typeof AudioEncoder === 'undefined') return null;
    const seen = new Set<number>();
    for (const sampleRate of preferredRates) {
        if (seen.has(sampleRate)) continue;
        seen.add(sampleRate);
        try {
            const support = await AudioEncoder.isConfigSupported({
                bitrate: AUDIO_BITRATE,
                codec,
                numberOfChannels: 2,
                sampleRate,
            });
            if (support.supported) return sampleRate;
        } catch {
            // Try next candidate.
        }
    }
    return null;
}

/**
 * Probe WebCodecs support: prefer MP4 (H.264 + AAC), falling back to WebM
 * (VP9 or VP8 + Opus) when H.264 or AAC encoding is unavailable.
 */
export async function pickVideoRecordingProfile(
    rawWidth: number,
    rawHeight: number,
    engineSampleRate: number,
): Promise<VideoRecordingProfile> {
    if (
        typeof VideoEncoder === 'undefined' ||
        typeof AudioEncoder === 'undefined' ||
        typeof VideoFrame === 'undefined' ||
        typeof AudioData === 'undefined'
    ) {
        throw new Error(
            'WebCodecs video recording is not available in this environment.',
        );
    }

    const { width, height } = normalizeVideoSize(rawWidth, rawHeight);
    const videoBitrate = pickVideoBitrate(width, height);

    const aacRates =
        engineSampleRate <= 96_000
            ? [engineSampleRate, 48_000, 44_100]
            : [48_000, 44_100];

    const attempts: {
        container: VideoContainerFormat;
        videoCandidates: string[];
        videoExtra?: Partial<VideoEncoderConfig>;
        muxerVideoCodec: VideoRecordingProfile['muxerVideoCodec'];
        audioCodec: string;
        muxerAudioCodec: VideoRecordingProfile['muxerAudioCodec'];
        audioRates: number[];
    }[] = [
        {
            audioCodec: 'mp4a.40.2',
            audioRates: aacRates,
            container: 'mp4',
            muxerAudioCodec: 'aac',
            muxerVideoCodec: 'avc',
            videoCandidates: h264Candidates(width, height),
            videoExtra: { avc: { format: 'avc' } },
        },
        {
            audioCodec: 'opus',
            audioRates: [48_000],
            container: 'webm',
            muxerAudioCodec: 'A_OPUS',
            muxerVideoCodec: 'V_VP9',
            videoCandidates: vp9Candidates(width, height),
        },
        {
            audioCodec: 'opus',
            audioRates: [48_000],
            container: 'webm',
            muxerAudioCodec: 'A_OPUS',
            muxerVideoCodec: 'V_VP8',
            videoCandidates: ['vp8'],
        },
    ];

    for (const attempt of attempts) {
        const videoCodec = await firstSupportedVideoCodec(
            attempt.videoCandidates,
            width,
            height,
            videoBitrate,
            attempt.videoExtra,
        );
        if (!videoCodec) continue;
        const audioSampleRate = await firstSupportedAudioRate(
            attempt.audioCodec,
            attempt.audioRates,
        );
        if (!audioSampleRate) continue;
        return {
            audioBitrate: AUDIO_BITRATE,
            audioCodec: attempt.audioCodec,
            audioSampleRate,
            container: attempt.container,
            height,
            muxerAudioCodec: attempt.muxerAudioCodec,
            muxerVideoCodec: attempt.muxerVideoCodec,
            videoBitrate,
            videoCodec,
            width,
        };
    }

    throw new Error(
        'No supported video and audio encoder combination was found (tried MP4 H.264/AAC and WebM VP9/VP8/Opus).',
    );
}

interface ActiveMuxer {
    addVideoChunk(
        chunk: EncodedVideoChunk,
        meta?: EncodedVideoChunkMetadata,
    ): void;
    addAudioChunk(
        chunk: EncodedAudioChunk,
        meta?: EncodedAudioChunkMetadata,
    ): void;
    finalize(): void;
}

/**
 * Wrap `Mp4Muxer` so encoded chunks whose `duration` was dropped to `null` by a
 * platform encoder still get a valid finite duration for `addVideoChunkRaw` /
 * `addAudioChunkRaw` (which throws `TypeError` on `null`).
 */
function createMp4MuxerAdapter(
    profile: VideoRecordingProfile,
    onData: (data: Uint8Array, position: number) => void,
): ActiveMuxer {
    const muxer = new Mp4Muxer({
        audio: {
            codec: 'aac',
            numberOfChannels: 2,
            sampleRate: profile.audioSampleRate,
        },
        fastStart: false,
        firstTimestampBehavior: 'cross-track-offset',
        target: new Mp4StreamTarget({
            chunkSize: STREAM_CHUNK_SIZE,
            chunked: true,
            onData,
        }),
        video: {
            codec: 'avc',
            height: profile.height,
            width: profile.width,
        },
    });
    const fallbackAudioDurationUs = Math.round(
        (1024 / profile.audioSampleRate) * 1_000_000,
    );
    return {
        addAudioChunk(chunk, meta) {
            if (chunk.duration !== null && Number.isFinite(chunk.duration)) {
                muxer.addAudioChunk(chunk, meta);
            } else {
                const data = new Uint8Array(chunk.byteLength);
                chunk.copyTo(data);
                muxer.addAudioChunkRaw(
                    data,
                    chunk.type,
                    chunk.timestamp,
                    fallbackAudioDurationUs,
                    meta,
                );
            }
        },
        addVideoChunk(chunk, meta) {
            if (chunk.duration !== null && Number.isFinite(chunk.duration)) {
                muxer.addVideoChunk(chunk, meta);
            } else {
                const data = new Uint8Array(chunk.byteLength);
                chunk.copyTo(data);
                muxer.addVideoChunkRaw(
                    data,
                    chunk.type,
                    chunk.timestamp,
                    FRAME_DURATION_US,
                    meta,
                );
            }
        },
        finalize() {
            muxer.finalize();
        },
    };
}

/**
 * Records the performance window's composited canvas together with the audio
 * engine's primary stereo pair into an MP4 (or WebM fallback) file streamed
 * directly to disk via the main process.
 */
export class VideoRecorder {
    private readonly io: VideoRecorderIO;
    private readonly source: VideoFrameSource;
    private readonly profile: VideoRecordingProfile;
    private readonly filePath: string;
    private readonly muxer: ActiveMuxer;
    private readonly videoEncoder: VideoEncoder;
    private readonly audioEncoder: AudioEncoder;
    private readonly resampler: StereoResampler;
    private readonly onError?: (err: Error) => void;

    private stagingCanvas: HTMLCanvasElement | null = null;
    private stagingCtx: CanvasRenderingContext2D | null = null;
    private unsubComposite: (() => void) | null = null;
    private pollTimer: ReturnType<typeof setInterval> | null = null;
    private drainPromise: Promise<void> | null = null;
    private stopPromise: Promise<VideoRecordingFinished> | null = null;
    private stopping = false;
    private aborted = false;
    private failed: Error | null = null;
    private writeChain: Promise<void> = Promise.resolve();

    /** Timeline anchored to the audio sample clock for zero A/V drift. */
    private readonly startWallMs: number;
    private audioClockUs = 0;
    private audioClockWallMs: number;
    private hasAudioClock = false;
    private totalReceivedAudioFrames = 0;
    private totalEncodedAudioFrames = 0;
    private droppedAudioFrames = 0;

    private lastVideoCaptureWallMs = -Infinity;
    private lastVideoTimestampUs = -1;
    private lastKeyframeUs = -Infinity;
    private encodedVideoFrames = 0;

    private constructor(params: {
        io: VideoRecorderIO;
        source: VideoFrameSource;
        profile: VideoRecordingProfile;
        engineSampleRate: number;
        filePath: string;
        onError?: (err: Error) => void;
    }) {
        this.io = params.io;
        this.source = params.source;
        this.profile = params.profile;
        this.filePath = params.filePath;
        this.onError = params.onError;
        this.startWallMs = performance.now();
        this.audioClockWallMs = this.startWallMs;
        this.resampler = new StereoResampler(
            params.engineSampleRate,
            params.profile.audioSampleRate,
        );

        const onData = (data: Uint8Array, position: number) => {
            // Copy immediately: muxers reuse internal scratch buffers across callbacks.
            const copy = new Uint8Array(data.byteLength);
            copy.set(data);
            this.writeChain = this.writeChain
                .then(() => this.io.writeVideoFile(copy, position))
                .catch((err) => this.recordError(err));
        };

        if (params.profile.container === 'mp4') {
            this.muxer = createMp4MuxerAdapter(params.profile, onData);
        } else {
            this.muxer = new WebmMuxer({
                audio: {
                    codec: 'A_OPUS',
                    numberOfChannels: 2,
                    sampleRate: params.profile.audioSampleRate,
                },
                firstTimestampBehavior: 'offset',
                target: new WebmStreamTarget({
                    chunkSize: STREAM_CHUNK_SIZE,
                    chunked: true,
                    onData,
                }),
                video: {
                    codec: params.profile.muxerVideoCodec,
                    height: params.profile.height,
                    width: params.profile.width,
                },
            });
        }

        this.videoEncoder = new VideoEncoder({
            error: (err) => this.recordError(err),
            output: (chunk, meta) => {
                try {
                    this.muxer.addVideoChunk(chunk, meta);
                } catch (err) {
                    this.recordError(err);
                }
            },
        });

        this.audioEncoder = new AudioEncoder({
            error: (err) => this.recordError(err),
            output: (chunk, meta) => {
                try {
                    this.muxer.addAudioChunk(chunk, meta);
                } catch (err) {
                    this.recordError(err);
                }
            },
        });

        this.videoEncoder.configure({
            bitrate: params.profile.videoBitrate,
            codec: params.profile.videoCodec,
            framerate: TARGET_FPS,
            height: params.profile.height,
            latencyMode: 'realtime',
            width: params.profile.width,
            ...(params.profile.container === 'mp4'
                ? { avc: { format: 'avc' as const } }
                : {}),
        });

        this.audioEncoder.configure({
            bitrate: params.profile.audioBitrate,
            codec: params.profile.audioCodec,
            numberOfChannels: 2,
            sampleRate: params.profile.audioSampleRate,
        });

        // Capture frame 0 right away so static performance windows start at t=0.
        const sourceCanvas = params.source.outputCanvas;
        if (sourceCanvas && sourceCanvas.width > 0 && sourceCanvas.height > 0) {
            this.encodeCanvasFrame(sourceCanvas, this.startWallMs, true);
        }

        this.unsubComposite = this.source.onComposite((canvas) => {
            if (!this.stopping) {
                this.encodeCanvasFrame(canvas, performance.now(), false);
            }
        });

        this.pollTimer = setInterval(() => {
            this.pollTick();
        }, AUDIO_POLL_MS);
    }

    static async start(params: {
        directory: string;
        patchName?: string | null;
        io: VideoRecorderIO;
        source: VideoFrameSource;
        onError?: (err: Error) => void;
    }): Promise<VideoRecorder> {
        const canvas = params.source.outputCanvas;
        if (!canvas || canvas.width <= 0 || canvas.height <= 0) {
            throw new Error('Performance window canvas is not ready.');
        }

        // Probe codecs and open the file BEFORE starting the Rust audio stream
        // so setup latency does not pre-buffer audio ahead of video frame 0.
        const estimatedRate = await params.io.getSampleRate();
        const profile = await pickVideoRecordingProfile(
            canvas.width,
            canvas.height,
            estimatedRate,
        );
        const opened = await params.io.openVideoFile(
            params.directory,
            params.patchName,
            profile.container,
        );

        let streamStarted = false;
        try {
            const engineSampleRate = await params.io.startAudioStream();
            streamStarted = true;
            const recorder = new VideoRecorder({
                engineSampleRate,
                filePath: opened.path,
                io: params.io,
                onError: params.onError,
                profile,
                source: params.source,
            });
            if (recorder.failed) {
                const err = recorder.failed;
                await recorder.abort();
                throw err;
            }
            return recorder;
        } catch (err) {
            if (streamStarted) {
                await params.io.stopAudioStream().catch(() => undefined);
            }
            await params.io.closeVideoFile(true).catch(() => undefined);
            throw err;
        }
    }

    get format(): VideoContainerFormat {
        return this.profile.container;
    }

    private recordError(err: unknown): void {
        if (this.failed) return;
        this.failed = err instanceof Error ? err : new Error(String(err));
        if (!this.stopping && !this.aborted) {
            this.onError?.(this.failed);
        }
    }

    private stopCapture(): void {
        this.unsubComposite?.();
        this.unsubComposite = null;
        if (this.pollTimer !== null) {
            clearInterval(this.pollTimer);
            this.pollTimer = null;
        }
    }

    private closeEncoders(): void {
        if (this.videoEncoder.state !== 'closed') {
            this.videoEncoder.close();
        }
        if (this.audioEncoder.state !== 'closed') {
            this.audioEncoder.close();
        }
    }

    /** Current recording timestamp in microseconds, locked to the audio sample clock. */
    private currentTimestampUs(nowMs: number): number {
        const rawUs = this.hasAudioClock
            ? this.audioClockUs +
              Math.max(0, nowMs - this.audioClockWallMs) * 1000
            : Math.max(0, nowMs - this.startWallMs) * 1000;
        const rounded = Math.round(rawUs);
        if (this.lastVideoTimestampUs < 0) return Math.max(0, rounded);
        return Math.max(this.lastVideoTimestampUs + 1_000, rounded);
    }

    private getScaledSource(
        canvas: HTMLCanvasElement,
    ): HTMLCanvasElement | null {
        if (
            canvas.width === this.profile.width &&
            canvas.height === this.profile.height
        ) {
            return canvas;
        }
        if (!this.stagingCanvas && typeof document !== 'undefined') {
            this.stagingCanvas = document.createElement('canvas');
            this.stagingCanvas.width = this.profile.width;
            this.stagingCanvas.height = this.profile.height;
            this.stagingCtx = this.stagingCanvas.getContext('2d');
        }
        if (!this.stagingCanvas || !this.stagingCtx) {
            return null;
        }
        this.stagingCtx.drawImage(
            canvas,
            0,
            0,
            this.profile.width,
            this.profile.height,
        );
        return this.stagingCanvas;
    }

    private encodeCanvasFrame(
        canvas: HTMLCanvasElement,
        nowMs: number,
        force: boolean,
    ): void {
        if (this.aborted || this.failed) return;
        if (this.videoEncoder.state !== 'configured') return;
        if (
            !force &&
            nowMs - this.lastVideoCaptureWallMs < MIN_FRAME_INTERVAL_MS
        ) {
            return;
        }
        if (
            !force &&
            this.videoEncoder.encodeQueueSize >= MAX_VIDEO_ENCODE_QUEUE
        ) {
            return;
        }
        if (canvas.width <= 0 || canvas.height <= 0) return;

        const sourceElement = this.getScaledSource(canvas);
        if (!sourceElement) return;

        const timestamp = this.currentTimestampUs(nowMs);
        const frame = new VideoFrame(sourceElement, {
            duration: FRAME_DURATION_US,
            timestamp,
        });
        try {
            const keyFrame =
                this.encodedVideoFrames === 0 ||
                timestamp - this.lastKeyframeUs >= KEYFRAME_INTERVAL_US;
            this.videoEncoder.encode(frame, { keyFrame });
            this.lastVideoCaptureWallMs = nowMs;
            this.lastVideoTimestampUs = timestamp;
            this.encodedVideoFrames++;
            if (keyFrame) {
                this.lastKeyframeUs = timestamp;
            }
        } catch (err) {
            this.recordError(err);
        } finally {
            frame.close();
        }
    }

    private encodePcm(pcm: Float32Array<ArrayBuffer>): void {
        const frames = Math.floor(pcm.length / 2);
        if (
            frames === 0 ||
            this.failed ||
            this.audioEncoder.state !== 'configured'
        ) {
            return;
        }
        const timestamp = Math.round(
            (this.totalEncodedAudioFrames / this.profile.audioSampleRate) *
                1_000_000,
        );
        const audioData = new AudioData({
            data: pcm,
            format: 'f32',
            numberOfChannels: 2,
            numberOfFrames: frames,
            sampleRate: this.profile.audioSampleRate,
            timestamp,
        });
        try {
            this.audioEncoder.encode(audioData);
            this.totalEncodedAudioFrames += frames;
        } catch (err) {
            this.recordError(err);
        } finally {
            audioData.close();
        }
    }

    private encodeAudioChunk(chunk: RecordingAudioStreamChunk | null): void {
        if (!chunk || this.aborted || this.failed) return;
        this.droppedAudioFrames = Math.max(
            this.droppedAudioFrames,
            chunk.droppedFrames,
        );
        const inputFrames = Math.floor(chunk.samples.length / 2);
        if (inputFrames === 0) return;

        this.totalReceivedAudioFrames += inputFrames;
        this.audioClockUs =
            (this.totalReceivedAudioFrames / chunk.sampleRate) * 1_000_000;
        this.audioClockWallMs = performance.now();
        this.hasAudioClock = true;

        const resampled = this.resampler.process(chunk.samples);
        const pcmData =
            resampled.buffer instanceof ArrayBuffer
                ? new Float32Array(
                      resampled.buffer,
                      resampled.byteOffset,
                      resampled.length,
                  )
                : new Float32Array(resampled);
        this.encodePcm(pcmData);
    }

    private pollTick(): void {
        if (this.stopping || this.aborted || this.failed) return;
        const nowMs = performance.now();
        if (
            nowMs - this.lastVideoCaptureWallMs >= STATIC_KEEPALIVE_MS &&
            this.source.outputCanvas
        ) {
            this.encodeCanvasFrame(this.source.outputCanvas, nowMs, false);
        }
        if (this.drainPromise) return;
        this.drainPromise = this.io
            .drainAudioStream()
            .then((chunk) => {
                if (!this.aborted) {
                    this.encodeAudioChunk(chunk);
                }
            })
            .catch((err) => this.recordError(err))
            .finally(() => {
                this.drainPromise = null;
            });
    }

    /** Finalize encoders and muxer and flush the output file to disk. */
    stop(): Promise<VideoRecordingFinished> {
        if (this.stopPromise) {
            return this.stopPromise;
        }
        this.stopping = true;
        this.stopPromise = this.finalizeAndClose();
        return this.stopPromise;
    }

    private async finalizeAndClose(): Promise<VideoRecordingFinished> {
        this.stopCapture();

        // Wait for any in-flight drainAudioStream so those samples are encoded
        // before stopAudioStream collects the final tail.
        if (this.drainPromise) {
            await this.drainPromise;
        }

        const trailingAudio = await this.io.stopAudioStream().catch(() => null);
        this.encodeAudioChunk(trailingAudio);

        // Capture one final frame so the video reaches the end of the audio take.
        if (this.source.outputCanvas) {
            this.encodeCanvasFrame(
                this.source.outputCanvas,
                performance.now(),
                true,
            );
        }

        // If no audio ever arrived (instant start/stop), encode a short silent
        // frame so container muxers finalize cleanly.
        if (this.totalEncodedAudioFrames === 0) {
            this.encodePcm(new Float32Array(1024 * 2));
        }

        try {
            if (!this.failed) {
                if (this.videoEncoder.state === 'configured') {
                    await this.videoEncoder.flush();
                }
                if (this.audioEncoder.state === 'configured') {
                    await this.audioEncoder.flush();
                }
            }
            if (this.failed) {
                throw this.failed;
            }
            this.muxer.finalize();
            await this.writeChain;
            if (this.failed) {
                throw this.failed;
            }
            await this.io.closeVideoFile(false);
            return {
                droppedAudioFrames: this.droppedAudioFrames,
                format: this.profile.container,
                path: this.filePath,
            };
        } catch (err) {
            await this.writeChain;
            await this.io.closeVideoFile(true).catch(() => undefined);
            throw err;
        } finally {
            this.closeEncoders();
        }
    }

    /** Abort recording and delete any partial output file. */
    async abort(): Promise<void> {
        if (this.aborted) return;
        this.aborted = true;
        this.stopping = true;
        this.stopCapture();
        this.closeEncoders();
        await this.drainPromise;
        await this.io.stopAudioStream().catch(() => undefined);
        await this.writeChain;
        await this.io.closeVideoFile(true).catch(() => undefined);
    }
}
