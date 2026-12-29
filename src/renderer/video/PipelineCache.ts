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

/** A pass's compiled shader and the layout of what it binds. */
export interface PassPipeline {
    /** What the cache keeps it under. */
    key: string;
    pipeline: GPURenderPipeline;
    layout: GPUBindGroupLayout;
}

/** Audio history holds 32-bit floats, which WebGPU cannot filter. */
const sampleType = ({ kind }: VideoResource): GPUTextureSampleType =>
    kind === 'history' ? 'unfilterable-float' : 'float';

/**
 * The pipelines of the live program and of the one being built. Passes with
 * the same shader, targets and textures share one, so a pass that a patch
 * update leaves as it was compiles nothing.
 */
export class PipelineCache {
    private entries = new Map<string, Promise<PassPipeline>>();

    constructor(private readonly device: GPUDevice) {}

    /**
     * The pipeline drawing `pass` into targets of `formats`. Rejects with the
     * WGSL compiler's messages when the shader is invalid.
     */
    get(
        { textures, wgsl }: CompiledVideoPass,
        formats: GPUTextureFormat[],
    ): Promise<PassPipeline> {
        const sampleTypes = textures.map(sampleType);
        const key = [formats.join(), sampleTypes.join(), wgsl].join('\n');
        let entry = this.entries.get(key);
        if (entry === undefined) {
            entry = this.compile(key, wgsl, formats, sampleTypes);
            this.entries.set(key, entry);
        }
        return entry;
    }

    /** Holds `used`, the pipelines of the program that went live, and forgets the rest. */
    keep(used: PassPipeline[]): void {
        this.entries = new Map(
            used.map((entry) => [entry.key, Promise.resolve(entry)]),
        );
    }

    private async compile(
        key: string,
        wgsl: string,
        formats: GPUTextureFormat[],
        sampleTypes: GPUTextureSampleType[],
    ): Promise<PassPipeline> {
        const { device } = this;
        // An invalid shader is reported by the messages below, so its error is
        // kept from the device's uncaptured ones.
        device.pushErrorScope('validation');
        const module = device.createShaderModule({ code: wgsl });
        device.popErrorScope().catch(() => undefined);
        const info = await module.getCompilationInfo();
        const errors = info.messages.filter((m) => m.type === 'error');
        if (errors.length > 0) {
            throw new Error(
                errors
                    .map((m) => `${m.lineNum}:${m.linePos} ${m.message}`)
                    .join('\n'),
            );
        }
        const visibility = GPUShaderStage.FRAGMENT;
        const layout = device.createBindGroupLayout({
            entries: [
                { binding: 0, buffer: { type: 'uniform' }, visibility },
                ...[SAMPLER_BINDING, REPEAT_SAMPLER_BINDING].map((binding) => ({
                    binding,
                    sampler: { type: 'filtering' as const },
                    visibility,
                })),
                ...sampleTypes.map((type, k) => ({
                    binding: FIRST_TEXTURE_BINDING + k,
                    texture: { sampleType: type },
                    visibility,
                })),
            ],
        });
        const pipeline = await device.createRenderPipelineAsync({
            fragment: {
                entryPoint: 'fs',
                module,
                targets: formats.map((format) => ({ format })),
            },
            layout: device.createPipelineLayout({
                bindGroupLayouts: [layout],
            }),
            vertex: { entryPoint: 'vs', module },
        });
        return { key, layout, pipeline };
    }
}
