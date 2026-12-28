/// <reference types="@webgpu/types" />
import type {
    CompiledVideoShader,
    VideoPreviewFrame,
    VideoResource,
} from '../../shared/video/videoGraph';
import { AudioInputs } from './AudioInputs';
import { FrameStore } from './FrameStore';
import { cleared, type PassProgram, type PassTextures } from './PassProgram';
import { PipelineCache } from './PipelineCache';
import { PreviewCapture, previewSize } from './PreviewCapture';
import { ScopeBeams } from './ScopeBeams';
import type { PixelSize } from './SlotBank';
import { SourceTextures, type OpenStream } from './SourceTextures';
import { VideoProgram } from './VideoProgram';

/** Previews are drawn and read back on every Nth frame: 30 fps at 60 Hz. */
const PREVIEW_FRAME_INTERVAL = 2;

/**
 * Paints a patch's frames into any texture. It owns everything the picture
 * keeps on the GPU: the live program, the media, audio and scopes it reads,
 * and the frames it stores.
 */
export class PicturePainter {
    readonly audio: AudioInputs;
    readonly sources: SourceTextures;
    readonly scopes: ScopeBeams;
    private live: VideoProgram | null = null;
    private frameIndex = 0;
    private readonly pipelines: PipelineCache;
    private readonly frames: FrameStore;
    private readonly previews: PreviewCapture;
    private readonly sampler: GPUSampler;

    /** `format` is that of the textures painted into. */
    constructor(
        private readonly device: GPUDevice,
        private readonly format: GPUTextureFormat,
        {
            onError,
            onPreview,
            openStream,
        }: {
            /** Receives problems loading media. */
            onError: (message: string) => void;
            /** Receives each preview drawn, with the program that drew it. */
            onPreview: (
                frame: VideoPreviewFrame,
                drawnBy: VideoProgram,
            ) => void;
            openStream?: OpenStream;
        },
    ) {
        this.audio = new AudioInputs(device);
        this.sources = new SourceTextures(device, onError, openStream);
        this.scopes = new ScopeBeams(device);
        this.previews = new PreviewCapture(device, onPreview);
        this.pipelines = new PipelineCache(device);
        this.sampler = device.createSampler({
            addressModeU: 'clamp-to-edge',
            addressModeV: 'clamp-to-edge',
            magFilter: 'linear',
            minFilter: 'linear',
        });
        this.frames = new FrameStore(device, this.sampler);
    }

    /** The program frames are painted from, once {@link show} has made one live. */
    get program(): VideoProgram | null {
        return this.live;
    }

    /** Builds `compiled` beside the live program. */
    build(compiled: CompiledVideoShader): Promise<VideoProgram> {
        return VideoProgram.build(
            this.device,
            this.pipelines,
            this.format,
            compiled,
        );
    }

    /**
     * Makes `program` live in place of the one before it, or none. What both
     * use carries on: videos keep playing, and frame delays, scope trails and
     * audio samples are kept. Returns the audio tap slots that must be read
     * afresh.
     */
    show(program: VideoProgram | null): number[] {
        const forgotten = this.audio.reset(
            program?.histories ?? [],
            program?.tapStamps ?? [],
            program?.tapSlots.map(({ tap }) => tap) ?? [],
        );
        this.live?.destroy();
        this.live = program;
        this.pipelines.keep(program?.pipelines ?? []);
        this.frames.sync(program?.storedDelays ?? []);
        this.sources.sync(program?.sources ?? [], program?.sampledSourceCount);
        this.scopes.sync(program?.scopes ?? []);
        if (program === null) this.previews.resize(0, 0, 0);
        return forgotten;
    }

    /**
     * Paints one frame of the live program into `target`, which is `size`
     * pixels, at `time` seconds, or black when it draws nothing. Every other
     * frame also draws the previews when `withPreviews` is set.
     */
    paint(
        target: GPUTextureView,
        {
            size,
            time,
            withPreviews,
        }: { size: PixelSize; time: number; withPreviews: boolean },
    ): void {
        const program = this.live;
        const encoder = this.device.createCommandEncoder();
        if (program === null || !program.draws) {
            this.clear(encoder, target);
            this.device.queue.submit([encoder.finish()]);
            return;
        }
        this.frames.resize(size.width, size.height);
        this.scopes.resize(size.width, size.height);
        this.audio.update(program);
        this.scopes.draw(
            encoder,
            this.audio.history,
            program.slotValues,
            (row) => this.audio.filled(row),
        );
        this.sources.update();
        const small = previewSize(size.width / size.height);
        program.writeUniforms(time, size, small);

        const textures = this.textures();
        const { delays, screen } = program;
        if (screen === null) this.clear(encoder, target);
        else screen.draw(encoder, [target, ...this.stores(screen)], textures);
        delays?.draw(encoder, this.stores(delays), textures);
        const copied =
            withPreviews && this.frameIndex % PREVIEW_FRAME_INTERVAL === 0
                ? this.previews.draw(encoder, program, textures, small)
                : [];

        this.device.queue.submit([encoder.finish()]);
        this.previews.deliver(copied, program);
        this.frames.flip();
        this.frameIndex++;
    }

    destroy(): void {
        this.live?.destroy();
        this.live = null;
        this.previews.destroy();
        this.frames.destroy();
        this.audio.destroy();
        this.sources.destroy();
        this.scopes.destroy();
    }

    private clear(encoder: GPUCommandEncoder, target: GPUTextureView): void {
        encoder.beginRenderPass({ colorAttachments: [cleared(target)] }).end();
    }

    /** Where `pass` stores its frame delays this frame. */
    private stores(pass: PassProgram): GPUTextureView[] {
        return pass.delays.map((key) => this.frames.writeView(key));
    }

    /** The textures this frame's passes read. */
    private textures(): PassTextures {
        const { audio, frames, sampler, scopes, sources } = this;
        return {
            generation: `${frames.generation}:${audio.history.generation}:${sources.generation}:${scopes.generation}`,
            parity: frames.parity,
            sampler,
            view: (resource: VideoResource) => {
                switch (resource.kind) {
                    case 'history':
                        return audio.history.view;
                    case 'source':
                        return sources.view(resource.index);
                    case 'scope':
                        return scopes.view(resource.index);
                    case 'delay':
                        return frames.readView(resource.key);
                }
            },
        };
    }
}
