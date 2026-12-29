/// <reference types="@webgpu/types" />
import { FRAME_FORMAT } from './FrameStore';
import type { PixelSize } from './SlotBank';

/** Half-float keeps each track's picture from banding once others lie over it. */
export const LAYER_FORMAT = FRAME_FORMAT;

/**
 * Pictures of this frame, each in a layer of one array texture, its color scaled
 * by its alpha. A layer that a frame does not draw keeps an old picture.
 */
export class LayerTextures {
    /** Changes whenever the texture is replaced. */
    generation = 0;
    private texture: GPUTexture | null = null;
    private readonly targets: GPUTextureView[] = [];
    private all: GPUTextureView | null = null;

    constructor(private readonly device: GPUDevice) {}

    /** Makes `count` layers of `size` pixels. */
    resize({ height, width }: PixelSize, count: number): void {
        const { texture } = this;
        if (
            count === this.targets.length &&
            (texture === null ||
                (texture.width === width && texture.height === height))
        ) {
            return;
        }
        this.destroy();
        this.generation++;
        if (count === 0) return;
        const made = this.device.createTexture({
            format: LAYER_FORMAT,
            size: [width, height, count],
            usage:
                GPUTextureUsage.RENDER_ATTACHMENT |
                GPUTextureUsage.TEXTURE_BINDING |
                GPUTextureUsage.COPY_SRC,
        });
        this.texture = made;
        this.all = made.createView({ dimension: '2d-array' });
        for (let layer = 0; layer < count; layer++) {
            this.targets.push(
                made.createView({
                    arrayLayerCount: 1,
                    baseArrayLayer: layer,
                    dimension: '2d',
                }),
            );
        }
    }

    /** One layer, to draw or to read. */
    layer(index: number): GPUTextureView {
        return this.targets[index];
    }

    /** Copies one layer into `target`, of the same size and format. */
    copy(encoder: GPUCommandEncoder, index: number, target: GPUTexture): void {
        encoder.copyTextureToTexture(
            { origin: [0, 0, index], texture: this.texture! },
            { texture: target },
            [target.width, target.height],
        );
    }

    /** Every layer, to read; null without any. */
    get view(): GPUTextureView | null {
        return this.all;
    }

    destroy(): void {
        this.texture?.destroy();
        this.texture = null;
        this.all = null;
        this.targets.length = 0;
    }
}
