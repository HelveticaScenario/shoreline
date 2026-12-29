/// <reference types="@webgpu/types" />
import type { VideoMixState } from '@modular/core';
import type {
    CompiledVideoShader,
    VideoPreviewFrame,
    VideoResource,
} from '../../shared/video/videoGraph';
import { VIDEO_MAIN_KEY, type VideoLevel } from '../../shared/video/videoMix';
import { AudioInputs } from './AudioInputs';
import { Compositor } from './Compositor';
import { FrameStore, nameKey, ownKey, pictureKey } from './FrameStore';
import { GroupMixes } from './GroupMixes';
import { LayerTextures } from './LayerTextures';
import { LevelGlides } from './levelGlides';
import { cleared, type PassProgram, type PassTextures } from './PassProgram';
import { PipelineCache } from './PipelineCache';
import { PreviewCapture, previewSize } from './PreviewCapture';
import { ScopeBeams } from './ScopeBeams';
import type { PixelSize } from './SlotBank';
import { SourceTextures, type OpenStream } from './SourceTextures';
import {
    mainOpacity,
    playedLevels,
    trackLooks,
    tracksToDraw,
} from './stripStates';
import type { StripTarget } from './StripSheet';
import { VideoProgram } from './VideoProgram';

/** Previews and the pictures of strips are drawn on every Nth frame: 30 fps at 60 Hz. */
const SMALL_PICTURE_INTERVAL = 2;

/**
 * Paints a patch's frames into any texture. It owns everything the picture
 * keeps on the GPU: the live program, the media, audio and scopes it reads,
 * the frames it stores, the picture of each video track, what their names read,
 * the mixes of the groups, and the finished pictures.
 */
export class PicturePainter {
    readonly audio: AudioInputs;
    readonly sources: SourceTextures;
    readonly scopes: ScopeBeams;
    private live: VideoProgram | null = null;
    private frameIndex = 0;
    private readonly pipelines: PipelineCache;
    private readonly frames: FrameStore;
    /** Each track's picture, before they are laid over one another. */
    private readonly layers: LayerTextures;
    /**
     * The layer that holds each track's picture, by key, of the tracks drawn on
     * the last frame with small pictures or since.
     */
    private readonly drawn = new Map<string, number>();
    /**
     * What each track's name reads, for the tracks a pass reads by name. `frames`
     * keeps those that a pass reads a frame later.
     */
    private readonly names: LayerTextures;
    /** The layer of `names` that holds each name the last frame gave there, by key. */
    private readonly given = new Map<string, number>();
    /**
     * The screen before the main function, where a pass reads it and none reads
     * its last frame, which `frames` keeps.
     */
    private readonly mix: LayerTextures;
    /** What the main function draws. */
    private readonly main: LayerTextures;
    private readonly compositor: Compositor;
    private readonly groups: GroupMixes;
    private readonly glides = new LevelGlides();
    private readonly previews: PreviewCapture;
    /** Holds a texture's border color beyond it. */
    private readonly sampler: GPUSampler;
    /** Repeats a texture beyond its border. */
    private readonly repeatSampler: GPUSampler;

    /** `format` is that of the textures painted into. */
    constructor(
        private readonly device: GPUDevice,
        format: GPUTextureFormat,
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
        const samplerOf = (mode: GPUAddressMode) =>
            device.createSampler({
                addressModeU: mode,
                addressModeV: mode,
                magFilter: 'linear',
                minFilter: 'linear',
            });
        this.sampler = samplerOf('clamp-to-edge');
        this.repeatSampler = samplerOf('repeat');
        this.frames = new FrameStore(device, this.sampler);
        this.layers = new LayerTextures(device);
        this.names = new LayerTextures(device);
        this.mix = new LayerTextures(device);
        this.main = new LayerTextures(device);
        this.compositor = new Compositor(device, format, this.sampler);
        this.groups = new GroupMixes(device, this.compositor);
    }

    /** The program frames are painted from, once {@link show} has made one live. */
    get program(): VideoProgram | null {
        return this.live;
    }

    /** Whether the next frame of a program draws previews, and the strips it is given. */
    get drawsSmallPictures(): boolean {
        return this.frameIndex % SMALL_PICTURE_INTERVAL === 0;
    }

    /** What each level of each video track played at on the last frame painted. */
    get levels(): Map<string, Partial<Record<VideoLevel, number>>> {
        return playedLevels(this.glides);
    }

    /**
     * Lets the levels that differ between `before` and `after`, two states of one
     * mix, take `seconds` to change, or the usual time when left out.
     */
    ramp(
        before: VideoMixState,
        after: VideoMixState,
        seconds: number | undefined,
    ): void {
        this.glides.ramp(before, after, seconds);
    }

    /** Builds `compiled` beside the live program. */
    build(compiled: CompiledVideoShader): Promise<VideoProgram> {
        return VideoProgram.build(this.device, this.pipelines, compiled);
    }

    /**
     * Makes `program` live in place of the one before it, or none. What both
     * use carries on: videos keep playing, and frame delays, finished pictures,
     * scope trails, audio samples and the levels of video tracks are kept.
     * Returns the audio tap slots that must be read afresh.
     */
    show(program: VideoProgram | null): number[] {
        const forgotten = this.audio.reset(
            program?.histories ?? [],
            program?.tapStamps ?? [],
            program?.tapSlots.map(({ tap }) => tap) ?? [],
        );
        this.live?.destroy();
        this.live = program;
        // The next frame then starts `drawn` over, before it draws into the layers.
        this.frameIndex = 0;
        this.pipelines.keep(program?.pipelines ?? []);
        this.frames.sync(program?.keptFrames ?? []);
        if (program !== null) this.keepNames(program);
        this.sources.sync(program?.sources ?? [], program?.sampledSourceCount);
        this.scopes.sync(program?.scopes ?? []);
        const tracks = program?.tracks.map(({ key }) => key) ?? [];
        this.glides.keep(
            tracks.length === 0 ? [] : [...tracks, VIDEO_MAIN_KEY],
        );
        if (program === null) this.previews.resize(0, 0, 0);
        // The next frame drawn sizes the layers, and this program draws none.
        if (!program?.draws) this.destroyPictures();
        return forgotten;
    }

    /**
     * Paints one frame of the live program into `target`, which is `size`
     * pixels, at `time` seconds, or black when it draws nothing. `mix` says
     * how its tracks mix, which show and whose names give a picture; without
     * one, the frame is black. Their levels and the main opacity glide by `now`,
     * the seconds of a clock that never goes back, as `time` does when the engine
     * starts. Every other frame also draws the previews when `withPreviews` is
     * set. `strips`, for a frame that {@link drawsSmallPictures}, has the pictures
     * of its tracks drawn too, hidden ones as well.
     */
    paint(
        target: GPUTextureView,
        {
            mix,
            now,
            size,
            strips,
            time,
            withPreviews,
        }: {
            mix: VideoMixState | null;
            now: number;
            size: PixelSize;
            strips: StripTarget | null;
            time: number;
            withPreviews: boolean;
        },
    ): void {
        const program = this.live;
        const encoder = this.device.createCommandEncoder();
        if (program === null || !program.draws) {
            this.clear(encoder, target);
            if (strips) this.drawStrips(encoder, strips);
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

        const { delays, groupsRead, main, mixRead, picturesRead, tracks } =
            program;
        this.layers.resize(size, tracks.length);
        this.names.resize(size, program.namesRead.size);
        this.given.clear();
        this.groups.begin(size, groupsRead);
        this.mix.resize(size, mixRead && !picturesRead.has(0) ? 1 : 0);
        this.main.resize(size, main === null ? 0 : 1);
        const textures = this.textures(program);
        if (this.drawsSmallPictures) this.drawn.clear();
        const drawsPreviews = withPreviews && this.drawsSmallPictures;
        const previews = drawsPreviews
            ? program.previews.map(({ pass }) => pass)
            : [];
        const layers = this.layers.view;
        if (layers === null) {
            this.clear(encoder, target);
        } else {
            this.glides.begin(now);
            this.drawTracks(
                encoder,
                layers,
                program,
                textures,
                mix,
                [main, delays, ...previews],
                strips?.cells,
            );
            this.finish(encoder, target, layers, program, textures);
        }
        if (strips) this.drawStrips(encoder, strips);
        for (const pass of [delays, ...previews]) {
            if (pass) this.groups.lay(encoder, pass, layers);
        }
        delays?.draw(encoder, this.stores(delays), textures);
        const copied = drawsPreviews
            ? this.previews.draw(encoder, program, textures, small)
            : [];

        this.device.queue.submit([encoder.finish()]);
        this.previews.deliver(copied, program);
        this.frames.flip();
        this.frameIndex++;
    }

    /**
     * Paints the pictures of `strips` as the last frames left them, or black for a
     * track they did not draw.
     */
    paintStrips(strips: StripTarget): void {
        const encoder = this.device.createCommandEncoder();
        this.drawStrips(encoder, strips);
        this.device.queue.submit([encoder.finish()]);
    }

    destroy(): void {
        this.live?.destroy();
        this.live = null;
        this.previews.destroy();
        this.frames.destroy();
        this.destroyPictures();
        this.compositor.destroy();
        this.audio.destroy();
        this.sources.destroy();
        this.scopes.destroy();
    }

    /**
     * Starts each name that `program` reads a frame late from what it gave on the
     * last frame, where `names` holds that.
     */
    private keepNames({ namesKept }: VideoProgram): void {
        const encoder = this.device.createCommandEncoder();
        for (const key of namesKept) {
            const layer = this.given.get(key);
            if (layer === undefined) continue;
            const target = this.frames.readTexture(nameKey(key));
            this.names.copy(encoder, layer, target);
        }
        this.device.queue.submit([encoder.finish()]);
    }

    /** Frees every picture that only the frame being drawn uses. */
    private destroyPictures(): void {
        const { groups, layers, main, mix, names } = this;
        for (const pictures of [groups, layers, main, mix, names]) {
            pictures.destroy();
        }
        this.drawn.clear();
        this.given.clear();
    }

    private clear(encoder: GPUCommandEncoder, target: GPUTextureView): void {
        encoder.beginRenderPass({ colorAttachments: [cleared(target)] }).end();
    }

    private drawStrips(
        encoder: GPUCommandEncoder,
        { cells, view }: StripTarget,
    ): void {
        const pictures = [...cells].flatMap(([key, cell]) => {
            const layer = this.drawn.get(key);
            return layer === undefined ? [] : [{ cell, layer }];
        });
        this.compositor.fill(encoder, view, this.layers.view, pictures);
    }

    /** Where `pass` stores its frame delays this frame. */
    private stores(pass: PassProgram): GPUTextureView[] {
        return pass.delays.map((key) => this.frames.writeView(key));
    }

    /**
     * Draws the tracks of `program` into `layers`, and what their names read, as
     * `mix` has them. It leaves out those that nothing shows, that none of
     * `readers`, the frame's other passes, has a use for, and that are not
     * `wanted` by themselves.
     */
    private drawTracks(
        encoder: GPUCommandEncoder,
        layers: GPUTextureView,
        program: VideoProgram,
        textures: PassTextures,
        mix: VideoMixState | null,
        readers: readonly (PassProgram | null)[],
        wanted: StripTarget['cells'] | undefined,
    ): void {
        const { compositor, glides, groups } = this;
        const { mainSignal, ownKept, slotValues, tracks } = program;
        const looks = trackLooks(tracks, mix, slotValues, glides);
        compositor.setMix(
            looks,
            mainOpacity(mainSignal, mix, slotValues, glides),
        );
        for (const step of tracksToDraw(program, looks, readers, wanted)) {
            const { index, isDrawn, name } = step;
            const { key, pass } = tracks[index];
            if (isDrawn && pass !== null) {
                this.drawn.set(key, index);
                groups.lay(encoder, pass, layers);
                pass.draw(
                    encoder,
                    [this.layers.layer(index), ...this.stores(pass)],
                    textures,
                );
                if (ownKept.has(key)) {
                    const kept = this.frames.writeTexture(ownKey(key));
                    this.layers.copy(encoder, index, kept);
                }
            }
            if (name === null) continue;
            const target = this.nameView(program, key);
            const layer = program.namesRead.get(key);
            if (layer !== undefined) this.given.set(key, layer);
            if (name === 'picture') {
                compositor.read(encoder, target, layers, index);
            } else compositor.empty(encoder, target);
        }
    }

    /**
     * Lays the tracks, which `layers` hold, over one another in each picture that
     * a pass of `program` reads, and shows the screen in `target` through the main
     * function and fader.
     */
    private finish(
        encoder: GPUCommandEncoder,
        target: GPUTextureView,
        layers: GPUTextureView,
        program: VideoProgram,
        textures: PassTextures,
    ): void {
        const { compositor, frames } = this;
        const { main, picturesRead } = program;
        for (const picture of picturesRead) {
            const view = frames.writeView(pictureKey(picture));
            compositor.finish(encoder, view, layers, picture);
        }
        let screen = this.mixView(program);
        if (screen !== null && !picturesRead.has(0)) {
            compositor.finish(encoder, screen, layers, 0);
        }
        if (main !== null) {
            this.groups.lay(encoder, main, layers);
            screen = this.main.layer(0);
            main.draw(encoder, [screen, ...this.stores(main)], textures);
        }
        if (screen === null) compositor.show(encoder, target, layers);
        else compositor.fade(encoder, target, screen);
    }

    /** Where `program` has the screen before the main function, or null when no pass reads it. */
    private mixView({
        mixRead,
        picturesRead,
    }: VideoProgram): GPUTextureView | null {
        if (picturesRead.has(0)) return this.frames.writeView(pictureKey(0));
        return mixRead ? this.mix.layer(0) : null;
    }

    /** What the name of the track `key` of `program` reads, to draw or to read. */
    private nameView(program: VideoProgram, key: string): GPUTextureView {
        if (program.namesKept.has(key)) {
            return this.frames.writeView(nameKey(key));
        }
        return this.names.layer(program.namesRead.get(key)!);
    }

    /** The textures the passes of `program` read this frame. */
    private textures(program: VideoProgram): PassTextures {
        const {
            audio,
            frames,
            groups,
            names,
            repeatSampler,
            sampler,
            scopes,
            sources,
        } = this;
        return {
            generation: `${frames.generation}:${audio.history.generation}:${sources.generation}:${scopes.generation}:${names.generation}:${this.mix.generation}:${groups.generation}`,
            parity: frames.parity,
            repeatSampler,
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
                    case 'track':
                        return this.nameView(program, resource.key);
                    case 'last':
                        return frames.readView(nameKey(resource.key));
                    case 'own':
                        return frames.readView(ownKey(resource.key));
                    case 'picture':
                        return frames.readView(pictureKey(resource.number));
                    case 'mix':
                        return this.mixView(program)!;
                    case 'group':
                        return groups.view(resource.index);
                }
            },
        };
    }
}
