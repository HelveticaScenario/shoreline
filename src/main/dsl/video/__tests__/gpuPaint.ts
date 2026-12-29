/// <reference types="@webgpu/types" />
import type { VideoStripSpec } from '@modular/core';
import type {
    CompiledVideoShader,
    VideoPreviewFrame,
} from '../../../../shared/video/videoGraph';
import { PicturePainter } from '../../../../renderer/video/PicturePainter';
import {
    layOut,
    type StripTarget,
} from '../../../../renderer/video/StripSheet';
import type { VideoProgram } from '../../../../renderer/video/VideoProgram';
import { gpuDevice } from './gpuValidation';
import { exec } from './videoExec';
import { stripState } from '../../../../shared/video/__tests__/stripState';

const FORMAT: GPUTextureFormat = 'rgba8unorm';

/** Reads one pixel of a painted frame, from 0 to 1 per channel, `x` and `y` counted from the top left. */
export type Pixels = (x: number, y: number) => number[];

/** A preview read back, with the program that drew it. */
interface DrawnPreview {
    frame: VideoPreviewFrame;
    drawnBy: VideoProgram;
}

/** Paints patches through the renderer's own {@link PicturePainter}, without a canvas. */
export class PaintBench {
    readonly painter: PicturePainter;
    /** Every preview read back so far. */
    readonly previews: DrawnPreview[] = [];
    /** The video tracks that do not show, as when another is soloed, by key. */
    readonly hidden = new Set<string>();
    /** The muted video tracks, which do not show and whose names read nothing. */
    readonly muted = new Set<string>();
    /** The blend and levels of the video tracks; those left out have no options. */
    strips: readonly Pick<VideoStripSpec, 'blend' | 'key' | 'levels'>[] = [];
    /** The keys of the tracks whose strips show their pictures. */
    onView: readonly string[] = [];
    /** The latest picture of each of those strips, by key. */
    readonly pictures = new Map<string, Pixels>();
    /** The main opacity, unless a signal sets it. */
    mainOpacity: number | undefined = 1;
    /** Seconds from each frame to the next, which the levels glide by. */
    frameSeconds = 0.02;
    private now = 0;

    private constructor(private readonly device: GPUDevice) {
        this.painter = new PicturePainter(device, FORMAT, {
            onError: (message) => {
                throw new Error(message);
            },
            onPreview: (frame, drawnBy) =>
                this.previews.push({ drawnBy, frame }),
        });
    }

    static async create(): Promise<PaintBench> {
        return new PaintBench(await gpuDevice());
    }

    /** Builds `shader` and makes it live, its tracks mixing as `strips` say. */
    async show(
        shader: CompiledVideoShader,
        strips: PaintBench['strips'] = [],
    ): Promise<VideoProgram> {
        const program = await this.painter.build(shader);
        this.strips = strips;
        this.painter.show(program);
        return program;
    }

    /** Runs `source` and plays it, its tracks and main fader set as the patch sets them. */
    async play(source: string): Promise<VideoProgram> {
        const { patch, video } = exec(source);
        const { mainOpacity, strips } = patch.mixer!.video!;
        this.mainOpacity = mainOpacity;
        this.muted.clear();
        for (const { key, mute } of strips) if (mute) this.muted.add(key);
        return this.show(video!, strips);
    }

    /** Paints one frame, `width` by `height` pixels, and reads it back. */
    async paint(width = 8, height = width, time = 0): Promise<Pixels> {
        const target = this.target(width, height);
        this.device.pushErrorScope('validation');
        const strips = this.painter.drawsSmallPictures
            ? this.openStrips()
            : null;
        const tracks = this.painter.program?.tracks ?? [];
        this.now += this.frameSeconds;
        this.painter.paint(target.createView(), {
            mix: {
                mainOpacity: this.mainOpacity,
                strips: tracks.map(({ key }) =>
                    stripState(key, {
                        ...this.strips.find((strip) => strip.key === key),
                        readable: !this.muted.has(key),
                        shown: !this.hidden.has(key) && !this.muted.has(key),
                    }),
                ),
                updateId: 1,
            },
            now: this.now,
            size: { height, width },
            strips,
            time,
            withPreviews: true,
        });
        const error = await this.device.popErrorScope();
        if (error) throw new Error(error.message);
        if (strips) await this.readStrips(strips);
        return this.read(target);
    }

    /** Paints the strips on view while no frame is drawn. */
    async paintHeldStrips(): Promise<void> {
        const strips = this.openStrips()!;
        this.painter.paintStrips(strips);
        await this.readStrips(strips);
    }

    private target(width: number, height: number): GPUTexture {
        return this.device.createTexture({
            format: FORMAT,
            size: [width, height],
            usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
        });
    }

    /** A cell for each strip on view, as the renderer lays them out; null without any. */
    private openStrips(): (StripTarget & { texture: GPUTexture }) | null {
        if (this.onView.length === 0) return null;
        const { cells, height, width } = layOut(
            this.onView,
            this.device.limits.maxTextureDimension2D,
        );
        const texture = this.target(width, height);
        return { cells, texture, view: texture.createView() };
    }

    private async readStrips({
        cells,
        texture,
    }: StripTarget & { texture: GPUTexture }): Promise<void> {
        const pixels = await this.read(texture);
        for (const [key, cell] of cells) {
            this.pictures.set(key, (x, y) => pixels(cell.x + x, cell.y + y));
        }
    }

    /** Reads `texture` back, and frees it. */
    private async read(texture: GPUTexture): Promise<Pixels> {
        const { device } = this;
        const { height, width } = texture;
        const bytesPerRow = Math.ceil((width * 4) / 256) * 256;
        const staging = device.createBuffer({
            size: bytesPerRow * height,
            usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
        });
        const encoder = device.createCommandEncoder();
        encoder.copyTextureToBuffer(
            { texture },
            { buffer: staging, bytesPerRow },
            [width, height],
        );
        device.queue.submit([encoder.finish()]);
        await staging.mapAsync(GPUMapMode.READ);
        const data = new Uint8Array(staging.getMappedRange().slice(0));
        staging.destroy();
        texture.destroy();
        return (x, y) => {
            const at = y * bytesPerRow + x * 4;
            return [...data.subarray(at, at + 4)].map((v) => v / 255);
        };
    }
}
