/// <reference types="@webgpu/types" />
import type { Compositor } from './Compositor';
import { LayerTextures } from './LayerTextures';
import type { PassProgram } from './PassProgram';
import type { PixelSize } from './SlotBank';
import { groupStack } from './stripStates';

/**
 * The mixes of the groups that passes read, on the frame being drawn. Each is
 * laid once a frame, before the first pass that reads it.
 */
export class GroupMixes {
    private readonly mixes: LayerTextures;
    /** The layer of `mixes` that holds each group's mix. */
    private layers: ReadonlyMap<number, number> = new Map();
    /** The groups whose mix this frame has. */
    private readonly laid = new Set<number>();

    constructor(
        device: GPUDevice,
        private readonly compositor: Compositor,
    ) {
        this.mixes = new LayerTextures(device);
    }

    /** Changes whenever a mix is in another texture. */
    get generation(): number {
        return this.mixes.generation;
    }

    /** Starts a frame of `size` pixels with a mix for each group of `layers`. */
    begin(size: PixelSize, layers: ReadonlyMap<number, number>): void {
        this.mixes.resize(size, layers.size);
        this.layers = layers;
        this.laid.clear();
    }

    /**
     * Lays the mixes that `pass` reads, from the `tracks` that this frame has
     * drawn into its layers, or null without any track.
     */
    lay(
        encoder: GPUCommandEncoder,
        pass: Pick<PassProgram, 'groupMixes'>,
        tracks: GPUTextureView | null,
    ): void {
        for (const group of pass.groupMixes) {
            if (this.laid.has(group)) continue;
            this.laid.add(group);
            const mix = this.view(group);
            if (tracks === null) this.compositor.empty(encoder, mix);
            else {
                this.compositor.finish(encoder, mix, tracks, groupStack(group));
            }
        }
    }

    /** The mix of `group`, to draw or to read. */
    view(group: number): GPUTextureView {
        return this.mixes.layer(this.layers.get(group)!);
    }

    destroy(): void {
        this.mixes.destroy();
    }
}
