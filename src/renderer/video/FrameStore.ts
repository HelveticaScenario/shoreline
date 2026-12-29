/// <reference types="@webgpu/types" />
import { delayOfKey } from '../../shared/video/videoGraph';
import { GROUND } from './compositorShader';

/** Half-float keeps a loop of pictures smooth where 8-bit would band and stall. */
export const FRAME_FORMAT: GPUTextureFormat = 'rgba16float';

/** Draws a texture over a whole target of another size. */
const RESCALE_WGSL = /* wgsl */ `
@group(0) @binding(0) var linear: sampler;
@group(0) @binding(1) var source: texture_2d<f32>;

struct Quad {
    @builtin(position) position: vec4f,
    @location(0) uv: vec2f,
}

@vertex
fn vs(@builtin(vertex_index) i: u32) -> Quad {
    let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
    return Quad(vec4f(p * 2.0 - 1.0, 0.0, 1.0), vec2f(p.x, 1.0 - p.y));
}

@fragment
fn fs(q: Quad) -> @location(0) vec4f {
    return textureSampleLevel(source, linear, q.uv, 0.0);
}
`;

/** Two textures that take turns: one holds the previous frame, the other takes this one. */
interface Entry {
    textures: [GPUTexture, GPUTexture];
    views: [GPUTextureView, GPUTextureView];
}

/** Names the finished picture `number` in a {@link FrameStore}. No frame delay has a key like these. */
export const pictureKey = (number: number) => `picture:${number}`;

/** Names what the name of the track `key` gives. */
export const nameKey = (key: string) => `name:${key}`;

/** Names the picture of the track `key`, before its options and mute. */
export const ownKey = (key: string) => `own:${key}`;

/**
 * What each frame delay stored, and what each finished picture and each track that
 * a pass reads late was, on the previous frame, by key. One whose key is still used
 * after a patch update keeps its picture, and so does a frame delay that is stored
 * for another track. A new one is transparent black, and the screen is as it is with
 * no track in it.
 */
export class FrameStore {
    /** Changes whenever a texture is created or destroyed. */
    generation = 0;
    private entries = new Map<string, Entry>();
    private width = 1;
    private height = 1;
    private side: 0 | 1 = 0;
    /** Read in place of a delay that nothing stores. */
    private readonly blank: GPUTexture;
    private readonly rescale: GPURenderPipeline;

    constructor(
        private readonly device: GPUDevice,
        private readonly sampler: GPUSampler,
    ) {
        this.blank = device.createTexture({
            format: FRAME_FORMAT,
            size: [1, 1],
            usage: GPUTextureUsage.TEXTURE_BINDING,
        });
        const module = device.createShaderModule({ code: RESCALE_WGSL });
        this.rescale = device.createRenderPipeline({
            fragment: {
                entryPoint: 'fs',
                module,
                targets: [{ format: FRAME_FORMAT }],
            },
            layout: 'auto',
            vertex: { entryPoint: 'vs', module },
        });
    }

    /** Which side of each entry holds the previous frame. */
    get parity(): 0 | 1 {
        return this.side;
    }

    /** Holds the frames of `keys`, keeping those it already has. */
    sync(keys: readonly string[]): void {
        const held = this.entries;
        const screen = pictureKey(0);
        const ofDelay = new Map(
            [...held].map(([key, entry]) => [delayOfKey(key), entry]),
        );
        const encoder = this.device.createCommandEncoder();
        const started = (key: string): Entry => {
            const entry = this.create();
            const from = ofDelay.get(delayOfKey(key));
            if (from) {
                encoder.copyTextureToTexture(
                    { texture: from.textures[this.side] },
                    { texture: entry.textures[this.side] },
                    [this.width, this.height],
                );
            }
            return entry;
        };
        this.entries = new Map(
            keys.map((key) => [key, held.get(key) ?? started(key)]),
        );
        this.device.queue.submit([encoder.finish()]);
        if (this.entries.has(screen) && !held.has(screen)) this.ground(screen);
        for (const [key, entry] of held) {
            if (!this.entries.has(key)) destroyEntry(entry);
        }
        this.generation++;
    }

    /** Sizes every entry to the frame, redrawing the previous frame at the new size. */
    resize(width: number, height: number): void {
        if (width === this.width && height === this.height) return;
        this.width = width;
        this.height = height;
        if (this.entries.size === 0) return;
        const encoder = this.device.createCommandEncoder();
        const replaced = [...this.entries];
        for (const [key, old] of replaced) {
            const entry = this.create();
            this.redraw(encoder, old.views[this.side], entry.views[this.side]);
            this.entries.set(key, entry);
        }
        this.device.queue.submit([encoder.finish()]);
        for (const [, old] of replaced) destroyEntry(old);
        this.generation++;
    }

    /** The previous frame of `key`. */
    readView(key: string): GPUTextureView {
        return (
            this.entries.get(key)?.views[this.side] ?? this.blank.createView()
        );
    }

    /** Where this frame of `key` is drawn. */
    writeView(key: string): GPUTextureView {
        return this.entries.get(key)!.views[1 - this.side];
    }

    /** What {@link readView} reads of a stored `key`, to copy a picture of the frame's size to. */
    readTexture(key: string): GPUTexture {
        return this.entries.get(key)!.textures[this.side];
    }

    /** What {@link writeView} draws into, to copy a picture of the frame's size to. */
    writeTexture(key: string): GPUTexture {
        return this.entries.get(key)!.textures[1 - this.side];
    }

    /** Makes the frame just drawn the previous one. */
    flip(): void {
        this.side = this.side === 0 ? 1 : 0;
    }

    destroy(): void {
        this.sync([]);
        this.blank.destroy();
    }

    /** Makes the previous frame of `key` the screen without a track. */
    private ground(key: string): void {
        const encoder = this.device.createCommandEncoder();
        encoder
            .beginRenderPass({
                colorAttachments: [
                    {
                        clearValue: GROUND,
                        loadOp: 'clear',
                        storeOp: 'store',
                        view: this.readView(key),
                    },
                ],
            })
            .end();
        this.device.queue.submit([encoder.finish()]);
    }

    private redraw(
        encoder: GPUCommandEncoder,
        from: GPUTextureView,
        to: GPUTextureView,
    ): void {
        const pass = encoder.beginRenderPass({
            colorAttachments: [{ loadOp: 'clear', storeOp: 'store', view: to }],
        });
        pass.setPipeline(this.rescale);
        pass.setBindGroup(
            0,
            this.device.createBindGroup({
                entries: [
                    { binding: 0, resource: this.sampler },
                    { binding: 1, resource: from },
                ],
                layout: this.rescale.getBindGroupLayout(0),
            }),
        );
        pass.draw(3);
        pass.end();
    }

    private create(): Entry {
        const make = () =>
            this.device.createTexture({
                format: FRAME_FORMAT,
                size: [this.width, this.height],
                usage:
                    GPUTextureUsage.RENDER_ATTACHMENT |
                    GPUTextureUsage.TEXTURE_BINDING |
                    GPUTextureUsage.COPY_DST |
                    GPUTextureUsage.COPY_SRC,
            });
        const textures: Entry['textures'] = [make(), make()];
        return {
            textures,
            views: [textures[0].createView(), textures[1].createView()],
        };
    }
}

const destroyEntry = ({ textures }: Entry) =>
    textures.forEach((texture) => texture.destroy());
