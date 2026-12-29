/// <reference types="@webgpu/types" />
import {
    COMPOSITOR_WGSL,
    MIX_FLOATS,
    NO_LAYER,
    writeMix,
} from './compositorShader';
import { LAYER_FORMAT } from './LayerTextures';
import { cleared } from './PassProgram';
import type { PictureCell } from './stripPictures';
import type { TrackLook } from './stripStates';

const TRANSPARENT: GPUColor = { a: 0, b: 0, g: 0, r: 0 };

/**
 * Places, colors and lays the pictures of the video tracks over one another in
 * the finished picture or the group each plays into, and makes what their names
 * read and their strips show. Its shader is the same for every patch, so no option
 * of a track, nor hiding it, compiles anything.
 */
export class Compositor {
    /** Binds the layers of the tracks. */
    private readonly layersLayout: GPUBindGroupLayout;
    /** Binds one finished picture. */
    private readonly screenLayout: GPUBindGroupLayout;
    private readonly readPipeline: GPURenderPipeline;
    private readonly finishPipeline: GPURenderPipeline;
    private readonly finishScreenPipeline: GPURenderPipeline;
    private readonly showPipeline: GPURenderPipeline;
    private readonly fadePipeline: GPURenderPipeline;
    private readonly cellPipeline: GPURenderPipeline;
    private readonly uniform: GPUBuffer;
    private readonly staged = new Float32Array(MIX_FLOATS);
    /** The lowest layer that shows in each stack. */
    private lowest: ReadonlyMap<number, number> = new Map();
    /** What binds each texture drawn from. */
    private readonly groups = new WeakMap<GPUTextureView, GPUBindGroup>();

    /**
     * `format` is that of the textures the screen and the strips are shown in, and
     * `sampler` filters linearly.
     */
    constructor(
        private readonly device: GPUDevice,
        format: GPUTextureFormat,
        private readonly sampler: GPUSampler,
    ) {
        const module = device.createShaderModule({ code: COMPOSITOR_WGSL });
        const visibility = GPUShaderStage.FRAGMENT;
        const layoutOf = (texture: GPUBindGroupLayoutEntry) =>
            device.createBindGroupLayout({
                entries: [
                    texture,
                    { binding: 1, buffer: { type: 'uniform' }, visibility },
                    { binding: 2, sampler: { type: 'filtering' }, visibility },
                ],
            });
        this.layersLayout = layoutOf({
            binding: 0,
            texture: { viewDimension: '2d-array' },
            visibility,
        });
        this.screenLayout = layoutOf({ binding: 3, texture: {}, visibility });
        const pipeline = (
            entryPoint: string,
            target: GPUTextureFormat,
            layout: GPUBindGroupLayout,
        ) =>
            device.createRenderPipeline({
                fragment: { entryPoint, module, targets: [{ format: target }] },
                layout: device.createPipelineLayout({
                    bindGroupLayouts: [layout],
                }),
                vertex: { entryPoint: 'vs', module },
            });
        this.readPipeline = pipeline('read', LAYER_FORMAT, this.layersLayout);
        this.finishPipeline = pipeline(
            'finish',
            LAYER_FORMAT,
            this.layersLayout,
        );
        this.finishScreenPipeline = pipeline(
            'finish_screen',
            LAYER_FORMAT,
            this.layersLayout,
        );
        this.showPipeline = pipeline('show', format, this.layersLayout);
        this.fadePipeline = pipeline('fade', format, this.screenLayout);
        this.cellPipeline = pipeline('cell', format, this.layersLayout);
        this.uniform = device.createBuffer({
            size: this.staged.byteLength,
            usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        });
    }

    /**
     * Sets how the track in each layer mixes, the lowest first, and the opacity
     * of the finished screen. It holds for all that the submission that follows
     * draws. The looks hide any layer that the frame has not drawn.
     */
    setMix(looks: readonly TrackLook[], main: number): void {
        this.lowest = writeMix(this.staged, looks, main);
        this.device.queue.writeBuffer(this.uniform, 0, this.staged);
    }

    /** Makes `target` transparent. */
    empty(encoder: GPUCommandEncoder, target: GPUTextureView): void {
        encoder
            .beginRenderPass({
                colorAttachments: [
                    { ...cleared(target), clearValue: TRANSPARENT },
                ],
            })
            .end();
    }

    /**
     * Draws into `target` what the name of a track gives, whose picture `layer` of
     * `layers` holds.
     */
    read(
        encoder: GPUCommandEncoder,
        target: GPUTextureView,
        layers: GPUTextureView,
        layer: number,
    ): void {
        const group = this.layersGroup(layers);
        this.draw(encoder, target, this.readPipeline, group, layer);
    }

    /** Lays the tracks of the stack `stack`, out of all in `layers`, into `target`. */
    finish(
        encoder: GPUCommandEncoder,
        target: GPUTextureView,
        layers: GPUTextureView,
        stack: number,
    ): void {
        const group = this.layersGroup(layers);
        const pipeline =
            stack === 0 ? this.finishScreenPipeline : this.finishPipeline;
        this.draw(encoder, target, pipeline, group, this.lowestIn(stack));
    }

    /** Lays the tracks of the screen, out of all in `layers`, into `target` at the main opacity. */
    show(
        encoder: GPUCommandEncoder,
        target: GPUTextureView,
        layers: GPUTextureView,
    ): void {
        const group = this.layersGroup(layers);
        const lowest = this.lowestIn(0);
        this.draw(encoder, target, this.showPipeline, group, lowest);
    }

    /** Draws the picture `screen` over black into `target`, at the main opacity. */
    fade(
        encoder: GPUCommandEncoder,
        target: GPUTextureView,
        screen: GPUTextureView,
    ): void {
        const group = this.group(this.screenLayout, 3, screen);
        this.draw(encoder, target, this.fadePipeline, group, 0);
    }

    /**
     * Draws into `target`, over black, the picture that the strip of each track of
     * `cells` shows, from its layer of `layers`.
     */
    fill(
        encoder: GPUCommandEncoder,
        target: GPUTextureView,
        layers: GPUTextureView | null,
        cells: readonly { cell: PictureCell; layer: number }[],
    ): void {
        const pass = encoder.beginRenderPass({
            colorAttachments: [cleared(target)],
        });
        if (layers !== null) {
            pass.setPipeline(this.cellPipeline);
            pass.setBindGroup(0, this.layersGroup(layers));
            for (const { cell, layer } of cells) {
                pass.setViewport(cell.x, cell.y, cell.width, cell.height, 0, 1);
                pass.draw(3, 1, 0, layer);
            }
        }
        pass.end();
    }

    destroy(): void {
        this.uniform.destroy();
    }

    private draw(
        encoder: GPUCommandEncoder,
        target: GPUTextureView,
        pipeline: GPURenderPipeline,
        group: GPUBindGroup,
        /** The layer the vertex stage passes on. */
        layer: number,
    ): void {
        const pass = encoder.beginRenderPass({
            colorAttachments: [cleared(target)],
        });
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, group);
        pass.draw(3, 1, 0, layer);
        pass.end();
    }

    private lowestIn(stack: number): number {
        return this.lowest.get(stack) ?? NO_LAYER;
    }

    private layersGroup(layers: GPUTextureView): GPUBindGroup {
        return this.group(this.layersLayout, 0, layers);
    }

    /** What binds `view` at `binding`, which is the same each time for one view. */
    private group(
        layout: GPUBindGroupLayout,
        binding: number,
        view: GPUTextureView,
    ): GPUBindGroup {
        let group = this.groups.get(view);
        if (group === undefined) {
            group = this.device.createBindGroup({
                entries: [
                    { binding, resource: view },
                    { binding: 1, resource: { buffer: this.uniform } },
                    { binding: 2, resource: this.sampler },
                ],
                layout,
            });
            this.groups.set(view, group);
        }
        return group;
    }
}
