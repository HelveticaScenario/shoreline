/// <reference types="@webgpu/types" />
import type {
    CompiledVideoPass,
    CompiledVideoShader,
    VideoCvSample,
    VideoHistory,
    VideoLevelSignals,
    VideoPlayhead,
    VideoSound,
    VideoScope,
    VideoSetting,
    VideoSourceDef,
} from '../../shared/video/videoGraph';
import { FRAME_FORMAT, nameKey, ownKey, pictureKey } from './FrameStore';
import { LAYER_FORMAT } from './LayerTextures';
import { PassProgram } from './PassProgram';
import type { PassPipeline, PipelineCache } from './PipelineCache';
import { PREVIEW_FORMAT } from './PreviewCapture';
import { type PixelSize, SlotBank } from './SlotBank';

/**
 * A pass WebGPU rejected is null, and the rest of the picture draws without it.
 * A frame delay it was to store is transparent black in every other pass.
 */
type BuiltPass = PassProgram | null;

const messageOf = (error: unknown) =>
    error instanceof Error ? error.message : String(error);

/** A patch's passes as GPU objects, with the values its uniform slots hold. */
export class VideoProgram {
    /**
     * The video tracks, the lowest first, by their keys in the mixer. Each is
     * laid into the mix of its `group`, or into the finished picture of its number
     * without one.
     */
    readonly tracks: {
        group?: number;
        key: string;
        pass: BuiltPass;
        picture: number;
        signals: VideoLevelSignals;
    }[];
    /** The index of every track, each after those it reads on this frame. */
    readonly drawOrder: readonly number[];
    /**
     * Numbers the tracks that a pass reads by name on this frame and none on the
     * next, by key.
     */
    readonly namesRead: ReadonlyMap<string, number>;
    /** The tracks whose names a pass reads on the next frame, by key. */
    readonly namesKept: ReadonlySet<string>;
    /** The tracks whose own pictures a pass reads on the next frame, by key. */
    readonly ownKept: ReadonlySet<string>;
    /** Numbers the groups whose mix a pass reads. */
    readonly groupsRead: ReadonlyMap<number, number>;
    /** The numbers of the pictures whose previous frame a pass reads. */
    readonly picturesRead: ReadonlySet<number>;
    /** Whether a pass reads the screen of this frame, before the main function. */
    readonly mixRead: boolean;
    /**
     * The numbers of the pictures a frame has a use for: those that a pass reads,
     * and the screen, unless the main function draws without it.
     */
    readonly picturesUsed: ReadonlySet<number>;
    /** Draws the main function; without it the screen is shown as it is. */
    readonly main: BuiltPass;
    /** What sets the main opacity, when that is a signal or a slider. */
    readonly mainSignal: VideoSetting | undefined;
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
    readonly sounds: VideoSound[];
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
        this.tracks = compiled.tracks.map((track) => ({
            ...track,
            pass: rest.shift() ?? null,
        }));
        this.drawOrder = compiled.drawOrder;
        this.namesKept = new Set(
            passes.flatMap((pass) => pass?.lateReads ?? []),
        );
        const drawn = new Set(
            this.tracks.flatMap(({ key, pass }) => (pass ? [key] : [])),
        );
        this.ownKept = new Set(
            passes.flatMap((pass) => pass?.ownReads ?? []),
        ).intersection(drawn);
        const read = new Set(
            passes.flatMap((pass) => pass?.reads ?? []),
        ).difference(this.namesKept);
        this.namesRead = new Map([...read].map((key, k) => [key, k]));
        const mixes = new Set(passes.flatMap((pass) => pass?.groupMixes ?? []));
        this.groupsRead = new Map([...mixes].map((group, k) => [group, k]));
        this.picturesRead = new Set(
            passes.flatMap((pass) => pass?.pictures ?? []),
        );
        this.mixRead = passes.some((pass) => pass?.readsMix);
        this.main = compiled.main.pass && (rest.shift() ?? null);
        this.mainSignal = compiled.main.signal;
        this.picturesUsed = new Set([
            ...this.picturesRead,
            ...(this.mixRead || this.main === null ? [0] : []),
        ]);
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
        this.sounds = compiled.sounds;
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
     * Builds every pass of `compiled`. A pass WebGPU rejects is left out and
     * reported in `errors`.
     */
    static async build(
        device: GPUDevice,
        pipelines: PipelineCache,
        compiled: CompiledVideoShader,
    ): Promise<VideoProgram> {
        const { delays, main, previews, tracks } = compiled;
        const wanted: {
            pass: CompiledVideoPass;
            /** The format of the pass's picture, when it has one. */
            picture: GPUTextureFormat[];
        }[] = [
            ...tracks.map(({ pass }) => ({ pass, picture: [LAYER_FORMAT] })),
            ...(main.pass
                ? [{ pass: main.pass, picture: [LAYER_FORMAT] }]
                : []),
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

    /** Whether the program has a picture for the screen, hidden or not. */
    get hasOutput(): boolean {
        return (
            this.main !== null ||
            this.tracks.some(
                ({ group, pass, picture }) =>
                    pass !== null && picture === 0 && group === undefined,
            )
        );
    }

    /** Whether the program draws anything; one that only tracks playheads does not. */
    get draws(): boolean {
        return this.passes.some((pass) => pass !== null);
    }

    /** The keys, in a `FrameStore`, of every frame it draws for the next. */
    get keptFrames(): string[] {
        return [
            ...this.passes.flatMap((pass) => pass?.delays ?? []),
            ...[...this.picturesRead].map(pictureKey),
            ...[...this.namesKept].map(nameKey),
            ...[...this.ownKept].map(ownKey),
        ];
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
