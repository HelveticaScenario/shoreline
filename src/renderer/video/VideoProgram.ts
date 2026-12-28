/// <reference types="@webgpu/types" />
import type {
    CompiledVideoPass,
    CompiledVideoShader,
    VideoCvSample,
    VideoHistory,
    VideoPlayhead,
    VideoScope,
    VideoSourceDef,
} from '../../shared/video/videoGraph';
import { FRAME_FORMAT } from './FrameStore';
import { PassProgram } from './PassProgram';
import type { PassPipeline, PipelineCache } from './PipelineCache';
import { PREVIEW_FORMAT } from './PreviewCapture';
import { type PixelSize, SlotBank } from './SlotBank';

/** A pass WebGPU rejected is null, and the rest of the picture draws without it. */
type BuiltPass = PassProgram | null;

const messageOf = (error: unknown) =>
    error instanceof Error ? error.message : String(error);

/** A patch's passes as GPU objects, with the values its uniform slots hold. */
export class VideoProgram {
    readonly screen: BuiltPass;
    /** Stores the frame delays that only previews read. */
    readonly delays: BuiltPass;
    /** In the order of the patch's previews, which is how frames name them. */
    readonly previews: { pass: BuiltPass; cv?: VideoCvSample }[];
    /** Why each rejected pass was, starting with what it draws. */
    readonly errors: readonly string[];
    /** Uniform slots fed by an audio signal, with the engine tap that carries it. */
    readonly tapSlots: { slot: number; tap: number }[];
    readonly histories: VideoHistory[];
    readonly sources: VideoSourceDef[];
    readonly sampledSourceCount: number;
    readonly playheads: VideoPlayhead[];
    readonly scopes: VideoScope[];
    /** Each tap slot's signal stamp, when the main process has set them. */
    readonly tapStamps: number[] | undefined;
    /** Uniform slots fed by each control, by the module id of its backing module. */
    private readonly controlSlots = new Map<string, number[]>();

    private constructor(
        compiled: CompiledVideoShader,
        private readonly slots: SlotBank,
        private readonly passes: BuiltPass[],
        errors: string[],
    ) {
        const rest = [...passes];
        this.screen = compiled.screen && (rest.shift() ?? null);
        this.delays = compiled.delays && (rest.shift() ?? null);
        this.previews = compiled.previews.map(({ cv }, k) => ({
            pass: rest[k],
            ...(cv !== undefined && { cv }),
        }));
        this.errors = errors;
        this.histories = compiled.histories;
        this.sources = compiled.sources;
        this.sampledSourceCount = compiled.sampledSourceCount;
        this.playheads = compiled.playheads;
        this.scopes = compiled.scopes;
        this.tapStamps = compiled.tapStamps;
        this.tapSlots = compiled.uniforms.flatMap((u) =>
            u.kind === 'tap' ? [{ slot: u.slot, tap: u.tap }] : [],
        );
        for (const u of compiled.uniforms) {
            this.setSlot(u.slot, u.value);
            if (u.kind !== 'control') continue;
            const bound = this.controlSlots.get(u.moduleId) ?? [];
            bound.push(u.slot);
            this.controlSlots.set(u.moduleId, bound);
        }
    }

    /**
     * Builds every pass of `compiled`, the screen's into `canvasFormat`. A pass
     * WebGPU rejects is left out and reported in `errors`.
     */
    static async build(
        device: GPUDevice,
        pipelines: PipelineCache,
        canvasFormat: GPUTextureFormat,
        compiled: CompiledVideoShader,
    ): Promise<VideoProgram> {
        const { delays, previews, screen } = compiled;
        const wanted: {
            pass: CompiledVideoPass;
            /** The format of the pass's picture, when it has one. */
            picture: GPUTextureFormat[];
        }[] = [
            ...(screen ? [{ pass: screen, picture: [canvasFormat] }] : []),
            ...(delays ? [{ pass: delays, picture: [] }] : []),
            ...previews.map(({ pass }) => ({
                pass,
                picture: [PREVIEW_FORMAT],
            })),
        ];
        const built = await Promise.allSettled(
            wanted.map(({ pass, picture }) =>
                pipelines.get(pass, [
                    ...picture,
                    ...pass.delays.map(() => FRAME_FORMAT),
                ]),
            ),
        );
        const slots = new SlotBank(
            device,
            compiled.uniforms.length,
            wanted.map(({ pass }) => pass.slots),
        );
        const errors: string[] = [];
        const passes = built.map((result, k) => {
            const { pass } = wanted[k];
            if (result.status === 'rejected') {
                errors.push(`${pass.label}: ${messageOf(result.reason)}`);
                return null;
            }
            return new PassProgram(
                device,
                pass,
                result.value,
                slots.binding(k),
            );
        });
        return new VideoProgram(compiled, slots, passes, errors);
    }

    /** Whether the program shows a picture. */
    get hasOutput(): boolean {
        return this.screen !== null;
    }

    /** Whether the program draws anything; one that only tracks playheads does not. */
    get draws(): boolean {
        return this.passes.some((pass) => pass !== null);
    }

    /** The keys of the frame delays its passes store. */
    get storedDelays(): string[] {
        return this.passes.flatMap((pass) => pass?.delays ?? []);
    }

    get pipelines(): PassPipeline[] {
        return this.passes.flatMap((pass) => pass?.pipeline ?? []);
    }

    /** Each uniform slot's value, which settings of the XY scopes read too. */
    get slotValues(): Float32Array {
        return this.slots.values;
    }

    setSlot(slot: number, value: number): void {
        this.slots.values[slot] = value;
    }

    /** Sets every input bound to the control `moduleId`, if any. */
    setControl(moduleId: string, value: number): void {
        for (const slot of this.controlSlots.get(moduleId) ?? []) {
            this.setSlot(slot, value);
        }
    }

    /** Hands this frame's values to the GPU, for passes drawn at `frame` and previews at `preview`. */
    writeUniforms(time: number, frame: PixelSize, preview: PixelSize): void {
        const firstPreview = this.passes.length - this.previews.length;
        this.slots.write(time, (pass) =>
            pass < firstPreview ? frame : preview,
        );
    }

    destroy(): void {
        this.slots.destroy();
    }
}
