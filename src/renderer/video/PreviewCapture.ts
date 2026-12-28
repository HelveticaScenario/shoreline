/// <reference types="@webgpu/types" />
import type { VideoPreviewFrame } from '../../shared/video/videoGraph';
import type { PassTextures } from './PassProgram';
import type { PixelSize } from './SlotBank';
import type { VideoProgram } from './VideoProgram';

export const PREVIEW_FORMAT: GPUTextureFormat = 'rgba8unorm';

/** WebGPU requires each texture row in a buffer copy to start on this boundary. */
const ROW_ALIGNMENT = 256;

/** Previews are drawn this many pixels tall, at the output's aspect ratio. */
const PREVIEW_HEIGHT = 144;
const PREVIEW_MIN_WIDTH = 64;
const PREVIEW_MAX_WIDTH = 512;

/** The size previews are drawn at beside an output of aspect ratio `aspect`. */
export const previewSize = (aspect: number): PixelSize => ({
    height: PREVIEW_HEIGHT,
    width: Math.min(
        PREVIEW_MAX_WIDTH,
        Math.max(PREVIEW_MIN_WIDTH, Math.round(PREVIEW_HEIGHT * aspect)),
    ),
});

interface Target {
    texture: GPUTexture;
    view: GPUTextureView;
    staging: GPUBuffer;
    /** True from the copy until its pixels have been delivered. */
    busy: boolean;
}

/**
 * Small render targets, one per preview, and the staging buffers that bring
 * their pixels back to the CPU. A target still being read back is skipped, so
 * a slow readback drops frames instead of queueing them.
 */
export class PreviewCapture {
    private targets: Target[] = [];
    private width = 0;
    private height = 0;
    private bytesPerRow = 0;

    constructor(
        private readonly device: GPUDevice,
        private readonly onFrame: (
            frame: VideoPreviewFrame,
            drawnBy: VideoProgram,
        ) => void,
    ) {}

    /** Sizes the set to `count` targets of `width` x `height` pixels. */
    resize(count: number, width: number, height: number): void {
        if (
            count === this.targets.length &&
            width === this.width &&
            height === this.height
        ) {
            return;
        }
        this.destroy();
        this.width = width;
        this.height = height;
        this.bytesPerRow =
            Math.ceil((width * 4) / ROW_ALIGNMENT) * ROW_ALIGNMENT;
        for (let k = 0; k < count; k++) {
            const texture = this.device.createTexture({
                format: PREVIEW_FORMAT,
                size: [width, height],
                usage:
                    GPUTextureUsage.RENDER_ATTACHMENT |
                    GPUTextureUsage.COPY_SRC,
            });
            this.targets.push({
                busy: false,
                staging: this.device.createBuffer({
                    size: this.bytesPerRow * height,
                    usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
                }),
                texture,
                view: texture.createView(),
            });
        }
    }

    /**
     * Draws the previews of `program` at `size`, and records copies of them.
     * One still being read back, or whose pass was rejected, is skipped.
     * Returns the previews copied, for {@link deliver}.
     */
    draw(
        encoder: GPUCommandEncoder,
        program: VideoProgram,
        textures: PassTextures,
        size: PixelSize,
    ): number[] {
        this.resize(program.previews.length, size.width, size.height);
        const copied: number[] = [];
        program.previews.forEach(({ pass }, k) => {
            const target = this.targets[k];
            if (pass === null || target.busy) return;
            target.busy = true;
            pass.draw(encoder, [target.view], textures);
            encoder.copyTextureToBuffer(
                { texture: target.texture },
                { buffer: target.staging, bytesPerRow: this.bytesPerRow },
                [this.width, this.height],
            );
            copied.push(k);
        });
        return copied;
    }

    /**
     * Reads back the targets `draw` copied. Call after submitting. Each frame
     * reaches `onFrame` with `drawnBy`, the program that drew it, since a
     * readback can land after another program has gone live.
     */
    deliver(indices: number[], drawnBy: VideoProgram): void {
        const { width, height, bytesPerRow } = this;
        for (const index of indices) {
            const target = this.targets[index];
            target.staging.mapAsync(GPUMapMode.READ).then(
                () => {
                    const mapped = new Uint8Array(
                        target.staging.getMappedRange(),
                    );
                    const data = new Uint8Array(width * height * 4);
                    for (let row = 0; row < height; row++) {
                        data.set(
                            mapped.subarray(
                                row * bytesPerRow,
                                row * bytesPerRow + width * 4,
                            ),
                            row * width * 4,
                        );
                    }
                    target.staging.unmap();
                    target.busy = false;
                    this.onFrame({ data, height, index, width }, drawnBy);
                },
                () => {
                    target.busy = false;
                },
            );
        }
    }

    destroy(): void {
        for (const target of this.targets) {
            target.texture.destroy();
            target.staging.destroy();
        }
        this.targets = [];
    }
}
