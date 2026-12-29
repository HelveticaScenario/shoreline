/// <reference types="@webgpu/types" />
import type {
    CompiledVideoPass,
    VideoResource,
} from '../../shared/video/videoGraph';
import {
    FIRST_TEXTURE_BINDING,
    REPEAT_SAMPLER_BINDING,
    SAMPLER_BINDING,
} from '../../shared/video/uniformLayout';
import type { PassPipeline } from './PipelineCache';

const CLEAR_COLOR: GPUColor = { a: 1, b: 0, g: 0, r: 0 };

/** A color target cleared to black. */
export const cleared = (
    view: GPUTextureView,
): GPURenderPassColorAttachment => ({
    clearValue: CLEAR_COLOR,
    loadOp: 'clear',
    storeOp: 'store',
    view,
});

/** The textures passes read this frame. */
export interface PassTextures {
    /** Changes whenever a texture is replaced. */
    generation: string;
    /** Which side of the frame delays holds the previous frame. */
    parity: 0 | 1;
    sampler: GPUSampler;
    repeatSampler: GPUSampler;
    view: (resource: VideoResource) => GPUTextureView;
}

/** One pass of a program: its pipeline, and the uniforms and textures it binds. */
export class PassProgram {
    /** The keys of the frame delays it stores, in the order of its last targets. */
    readonly delays: readonly string[];
    /** The tracks whose pictures of this frame it reads by name. */
    readonly reads: readonly string[];
    /** The tracks whose names it reads as they were on the previous frame. */
    readonly lateReads: readonly string[];
    /** The tracks whose own pictures of the previous frame it reads. */
    readonly ownReads: readonly string[];
    /** The groups whose mix it reads. */
    readonly groupMixes: readonly number[];
    /** The numbers of the pictures whose previous frame it reads. */
    readonly pictures: readonly number[];
    /** Whether it reads the screen of this frame, as the main function is given it. */
    readonly readsMix: boolean;
    private readonly textures: VideoResource[];
    /** A bind group per parity of the frame delays, made when first drawn. */
    private groups: [GPUBindGroup | null, GPUBindGroup | null] = [null, null];
    private generation = '';

    constructor(
        private readonly device: GPUDevice,
        compiled: CompiledVideoPass,
        readonly pipeline: PassPipeline,
        private readonly uniforms: GPUBufferBinding,
    ) {
        this.delays = compiled.delays;
        const tracksRead = (kind: 'last' | 'own' | 'track') =>
            compiled.textures.flatMap((resource) =>
                resource.kind === kind ? [resource.key] : [],
            );
        this.reads = tracksRead('track');
        this.lateReads = tracksRead('last');
        this.ownReads = tracksRead('own');
        this.groupMixes = compiled.textures.flatMap((resource) =>
            resource.kind === 'group' ? [resource.index] : [],
        );
        this.pictures = compiled.textures.flatMap((resource) =>
            resource.kind === 'picture' ? [resource.number] : [],
        );
        this.readsMix = compiled.textures.some(({ kind }) => kind === 'mix');
        this.textures = compiled.textures;
    }

    /** Draws into `targets`: the picture, when the pass has one, then its delays. */
    draw(
        encoder: GPUCommandEncoder,
        targets: GPUTextureView[],
        textures: PassTextures,
    ): void {
        const pass = encoder.beginRenderPass({
            colorAttachments: targets.map(cleared),
        });
        pass.setPipeline(this.pipeline.pipeline);
        pass.setBindGroup(0, this.group(textures));
        pass.draw(3);
        pass.end();
    }

    private group({
        generation,
        parity,
        repeatSampler,
        sampler,
        view,
    }: PassTextures): GPUBindGroup {
        if (generation !== this.generation) {
            this.groups = [null, null];
            this.generation = generation;
        }
        return (this.groups[parity] ??= this.device.createBindGroup({
            entries: [
                { binding: 0, resource: this.uniforms },
                { binding: SAMPLER_BINDING, resource: sampler },
                { binding: REPEAT_SAMPLER_BINDING, resource: repeatSampler },
                ...this.textures.map((resource, k) => ({
                    binding: FIRST_TEXTURE_BINDING + k,
                    resource: view(resource),
                })),
            ],
            layout: this.pipeline.layout,
        }));
    }
}
