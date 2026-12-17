import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    normalizeVideoSize,
    pickVideoBitrate,
    pickVideoRecordingProfile,
    VideoRecorder,
    type VideoRecorderIO,
} from './VideoRecorder';

interface FakeCodecSpec {
    supportedVideo: string[];
    supportedAudio: { codec: string; rates: number[] }[];
    videoPayload?: Uint8Array;
    audioPayload?: Uint8Array;
    videoMeta?: EncodedVideoChunkMetadata;
    audioMeta?: EncodedAudioChunkMetadata;
    /** Simulate encoders that drop `EncodedVideoChunk.duration` to `null`. */
    nullChunkDuration?: boolean;
}

describe('VideoRecorder', () => {
    const origVideoEncoder = globalThis.VideoEncoder;
    const origAudioEncoder = globalThis.AudioEncoder;
    const origVideoFrame = globalThis.VideoFrame;
    const origAudioData = globalThis.AudioData;
    const origEncodedVideoChunk = globalThis.EncodedVideoChunk;
    const origEncodedAudioChunk = globalThis.EncodedAudioChunk;

    afterEach(() => {
        globalThis.VideoEncoder = origVideoEncoder;
        globalThis.AudioEncoder = origAudioEncoder;
        globalThis.VideoFrame = origVideoFrame;
        globalThis.AudioData = origAudioData;
        globalThis.EncodedVideoChunk = origEncodedVideoChunk;
        globalThis.EncodedAudioChunk = origEncodedAudioChunk;
    });

    function installFakeCodecs(spec: FakeCodecSpec) {
        const videoConfigs: VideoEncoderConfig[] = [];
        const frameInits: { duration?: number; timestamp: number }[] = [];

        class FakeChunk {
            readonly byteLength: number;
            readonly duration: number | null;
            readonly timestamp: number;
            readonly type: 'key' | 'delta';
            private readonly payload: Uint8Array;
            constructor(init: {
                data: Uint8Array;
                duration: number | null;
                timestamp: number;
                type: 'key' | 'delta';
            }) {
                this.payload = init.data;
                this.byteLength = init.data.byteLength;
                this.duration = init.duration;
                this.timestamp = init.timestamp;
                this.type = init.type;
            }
            copyTo(dest: ArrayBufferView) {
                new Uint8Array(
                    dest.buffer,
                    dest.byteOffset,
                    dest.byteLength,
                ).set(this.payload);
            }
        }

        class FakeVideoFrame {
            readonly timestamp: number;
            readonly duration: number | null;
            constructor(
                _src: unknown,
                init: { duration?: number; timestamp: number },
            ) {
                this.timestamp = init.timestamp;
                this.duration = init.duration ?? null;
                frameInits.push(init);
            }
            close() {}
        }

        class FakeAudioData {
            readonly timestamp: number;
            constructor(init: { timestamp: number }) {
                this.timestamp = init.timestamp;
            }
            close() {}
        }

        class FakeVideoEncoder {
            static isConfigSupported = vi.fn(
                async (cfg: VideoEncoderConfig) => ({
                    supported: spec.supportedVideo.includes(cfg.codec),
                }),
            );
            state: CodecState = 'unconfigured';
            encodeQueueSize = 0;
            private readonly output: EncodedVideoChunkOutputCallback;
            constructor(init: VideoEncoderInit) {
                this.output = init.output;
            }
            configure(cfg: VideoEncoderConfig) {
                videoConfigs.push(cfg);
                this.state = 'configured';
            }
            encode(frame: FakeVideoFrame, opts?: VideoEncoderEncodeOptions) {
                const payload =
                    spec.videoPayload ??
                    new Uint8Array([0x82, 0x49, 0x83, 0x42, 0x00]);
                this.output(
                    new FakeChunk({
                        data: payload,
                        duration: spec.nullChunkDuration
                            ? null
                            : frame.duration,
                        timestamp: frame.timestamp,
                        type: opts?.keyFrame ? 'key' : 'delta',
                    }) as unknown as EncodedVideoChunk,
                    spec.videoMeta ?? {},
                );
            }
            async flush() {}
            close() {
                this.state = 'closed';
            }
        }

        class FakeAudioEncoder {
            static isConfigSupported = vi.fn(
                async (cfg: AudioEncoderConfig) => ({
                    supported: spec.supportedAudio.some(
                        (a) =>
                            a.codec === cfg.codec &&
                            a.rates.includes(cfg.sampleRate),
                    ),
                }),
            );
            state: CodecState = 'unconfigured';
            private readonly output: EncodedAudioChunkOutputCallback;
            constructor(init: AudioEncoderInit) {
                this.output = init.output;
            }
            configure() {
                this.state = 'configured';
            }
            encode(data: FakeAudioData) {
                const payload =
                    spec.audioPayload ?? new Uint8Array([0xfc, 0xff, 0xfe]);
                this.output(
                    new FakeChunk({
                        data: payload,
                        duration: spec.nullChunkDuration ? null : 20_000,
                        timestamp: data.timestamp,
                        type: 'key',
                    }) as unknown as EncodedAudioChunk,
                    spec.audioMeta ?? {},
                );
            }
            async flush() {}
            close() {
                this.state = 'closed';
            }
        }

        globalThis.EncodedVideoChunk =
            FakeChunk as unknown as typeof EncodedVideoChunk;
        globalThis.EncodedAudioChunk =
            FakeChunk as unknown as typeof EncodedAudioChunk;
        globalThis.VideoEncoder =
            FakeVideoEncoder as unknown as typeof VideoEncoder;
        globalThis.AudioEncoder =
            FakeAudioEncoder as unknown as typeof AudioEncoder;
        globalThis.VideoFrame = FakeVideoFrame as unknown as typeof VideoFrame;
        globalThis.AudioData = FakeAudioData as unknown as typeof AudioData;

        return { frameInits, videoConfigs };
    }

    it('rounds dimensions down to even sizes >= 2', () => {
        expect(normalizeVideoSize(1281, 721)).toEqual({
            height: 720,
            width: 1280,
        });
        expect(normalizeVideoSize(1, 1)).toEqual({ height: 2, width: 2 });
    });

    it('scales video bitrate within 4–20 Mbps', () => {
        expect(pickVideoBitrate(640, 360)).toBe(4_000_000);
        expect(pickVideoBitrate(1920, 1080)).toBe(12_441_600);
        expect(pickVideoBitrate(3840, 2160)).toBe(20_000_000);
    });

    it('prefers MP4 (H.264 + AAC) and selects Retina-capable levels above 1080p', async () => {
        installFakeCodecs({
            supportedAudio: [{ codec: 'mp4a.40.2', rates: [44_100, 48_000] }],
            supportedVideo: ['avc1.64002a', 'avc1.640034'],
        });
        const hd = await pickVideoRecordingProfile(1280, 720, 44_100);
        expect(hd.container).toBe('mp4');
        expect(hd.videoCodec).toBe('avc1.64002a');
        expect(hd.audioSampleRate).toBe(44_100);

        const retina = await pickVideoRecordingProfile(2560, 1440, 48_000);
        expect(retina.videoCodec).toBe('avc1.640034');
    });

    it('falls back to WebM (VP9 L5.1 on Retina / VP8 + Opus 48 kHz)', async () => {
        installFakeCodecs({
            supportedAudio: [{ codec: 'opus', rates: [48_000] }],
            supportedVideo: ['vp09.00.51.08'],
        });
        const retina = await pickVideoRecordingProfile(2560, 1440, 44_100);
        expect(retina.container).toBe('webm');
        expect(retina.muxerVideoCodec).toBe('V_VP9');
        expect(retina.videoCodec).toBe('vp09.00.51.08');
        expect(retina.audioSampleRate).toBe(48_000);

        installFakeCodecs({
            supportedAudio: [{ codec: 'opus', rates: [48_000] }],
            supportedVideo: ['vp8'],
        });
        const vp8 = await pickVideoRecordingProfile(1280, 720, 48_000);
        expect(vp8.muxerVideoCodec).toBe('V_VP8');
    });

    it('throws a clear error when no supported codecs exist', async () => {
        installFakeCodecs({ supportedAudio: [], supportedVideo: [] });
        await expect(
            pickVideoRecordingProfile(1280, 720, 48_000),
        ).rejects.toThrow(/No supported video and audio encoder/);
    });

    it('streams muxed WebM video and audio chunks to disk on start -> stop', async () => {
        const { frameInits, videoConfigs } = installFakeCodecs({
            supportedAudio: [{ codec: 'opus', rates: [48_000] }],
            supportedVideo: ['vp09.00.41.08'],
        });

        const callOrder: string[] = [];
        const writes: { bytes: number; position: number }[] = [];
        const io: VideoRecorderIO = {
            closeVideoFile: vi.fn(async () => ({
                path: '/tmp/test_2026-12-15.webm',
            })),
            drainAudioStream: vi.fn(async () => ({
                droppedFrames: 0,
                sampleRate: 48_000,
                samples: new Float32Array(960 * 2),
            })),
            getSampleRate: vi.fn(async () => 48_000),
            openVideoFile: vi.fn(async () => {
                callOrder.push('openVideoFile');
                return { path: '/tmp/test_2026-12-15.webm' };
            }),
            startAudioStream: vi.fn(async () => {
                callOrder.push('startAudioStream');
                return 48_000;
            }),
            stopAudioStream: vi.fn(async () => ({
                droppedFrames: 2,
                sampleRate: 48_000,
                samples: new Float32Array(960 * 2),
            })),
            writeVideoFile: vi.fn(async (chunk, position) => {
                writes.push({ bytes: chunk.byteLength, position });
            }),
        };
        const fakeCanvas = { height: 720, width: 1280 } as HTMLCanvasElement;
        const listeners = new Set<(c: HTMLCanvasElement) => void>();
        const source = {
            onComposite: (fn: (c: HTMLCanvasElement) => void) => {
                listeners.add(fn);
                return () => listeners.delete(fn);
            },
            outputCanvas: fakeCanvas,
        };

        const recorder = await VideoRecorder.start({
            directory: '/tmp',
            io,
            patchName: 'test.sl',
            source,
        });
        expect(recorder.format).toBe('webm');
        // Audio stream starts AFTER file open so setup latency doesn't desync A/V.
        expect(callOrder).toEqual(['openVideoFile', 'startAudioStream']);
        expect(videoConfigs[0]?.latencyMode).toBe('realtime');
        expect(frameInits[0]?.duration).toBeGreaterThan(0);

        for (const fn of listeners) fn(fakeCanvas);

        const finished = await recorder.stop();
        expect(finished).toEqual({
            droppedAudioFrames: 2,
            format: 'webm',
            path: '/tmp/test_2026-12-15.webm',
        });
        expect(io.closeVideoFile).toHaveBeenCalledWith(false);
        expect(writes.reduce((sum, w) => sum + w.bytes, 0)).toBeGreaterThan(0);
    });

    it('streams muxed MP4 (H.264 + AAC) even when encoder emits null chunk durations', async () => {
        const { videoConfigs } = installFakeCodecs({
            audioMeta: {
                decoderConfig: {
                    codec: 'mp4a.40.2',
                    description: new Uint8Array([0x11, 0x90]),
                    numberOfChannels: 2,
                    sampleRate: 48_000,
                },
            },
            audioPayload: new Uint8Array([0x21, 0x10, 0x04, 0x60]),
            nullChunkDuration: true,
            supportedAudio: [{ codec: 'mp4a.40.2', rates: [48_000] }],
            supportedVideo: ['avc1.64002a'],
            videoMeta: {
                decoderConfig: {
                    codec: 'avc1.64002a',
                    description: new Uint8Array([
                        1, 0x64, 0x00, 0x2a, 0xff, 0xe1, 0x00, 0x04, 0x67, 0x64,
                        0x00, 0x2a, 0x01, 0x00, 0x02, 0x68, 0xee,
                    ]),
                },
            },
            videoPayload: new Uint8Array([0x00, 0x00, 0x00, 0x02, 0x65, 0x88]),
        });

        const chunks: Uint8Array[] = [];
        const io: VideoRecorderIO = {
            closeVideoFile: vi.fn(async () => ({
                path: '/tmp/test_2026-12-15.mp4',
            })),
            drainAudioStream: vi.fn(async () => null),
            getSampleRate: vi.fn(async () => 48_000),
            openVideoFile: vi.fn(async () => ({
                path: '/tmp/test_2026-12-15.mp4',
            })),
            startAudioStream: vi.fn(async () => 48_000),
            stopAudioStream: vi.fn(async () => ({
                droppedFrames: 0,
                sampleRate: 48_000,
                samples: new Float32Array(1024 * 2),
            })),
            writeVideoFile: vi.fn(async (chunk) => {
                chunks.push(chunk);
            }),
        };
        const fakeCanvas = { height: 720, width: 1280 } as HTMLCanvasElement;
        const source = {
            onComposite: () => () => undefined,
            outputCanvas: fakeCanvas,
        };

        const recorder = await VideoRecorder.start({
            directory: '/tmp',
            io,
            patchName: 'test.sl',
            source,
        });
        expect(recorder.format).toBe('mp4');
        expect(videoConfigs[0]?.latencyMode).toBe('realtime');

        const finished = await recorder.stop();
        expect(finished).toEqual({
            droppedAudioFrames: 0,
            format: 'mp4',
            path: '/tmp/test_2026-12-15.mp4',
        });
        expect(io.closeVideoFile).toHaveBeenCalledWith(false);
        const firstBytes = chunks[0];
        expect(firstBytes).toBeDefined();
        expect(
            String.fromCharCode(
                firstBytes[4],
                firstBytes[5],
                firstBytes[6],
                firstBytes[7],
            ),
        ).toBe('ftyp');
    });
});
