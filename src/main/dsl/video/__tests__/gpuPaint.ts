/// <reference types="@webgpu/types" />
import type {
    CompiledVideoShader,
    VideoPreviewFrame,
} from '../../../../shared/video/videoGraph';
import { PicturePainter } from '../../../../renderer/video/PicturePainter';
import type { VideoProgram } from '../../../../renderer/video/VideoProgram';
import { gpuDevice } from './gpuValidation';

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

    /** Builds `shader` and makes it live. */
    async show(shader: CompiledVideoShader): Promise<VideoProgram> {
        const program = await this.painter.build(shader);
        this.painter.show(program);
        return program;
    }

    /** Paints one frame, `width` by `height` pixels, and reads it back. */
    async paint(width = 8, height = width, time = 0): Promise<Pixels> {
        const { device } = this;
        const target = device.createTexture({
            format: FORMAT,
            size: [width, height],
            usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
        });
        device.pushErrorScope('validation');
        this.painter.paint(target.createView(), {
            size: { height, width },
            time,
            withPreviews: true,
        });
        const bytesPerRow = Math.ceil((width * 4) / 256) * 256;
        const staging = device.createBuffer({
            size: bytesPerRow * height,
            usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
        });
        const encoder = device.createCommandEncoder();
        encoder.copyTextureToBuffer(
            { texture: target },
            { buffer: staging, bytesPerRow },
            [width, height],
        );
        device.queue.submit([encoder.finish()]);
        const error = await device.popErrorScope();
        if (error) throw new Error(error.message);
        await staging.mapAsync(GPUMapMode.READ);
        const data = new Uint8Array(staging.getMappedRange().slice(0));
        staging.destroy();
        target.destroy();
        return (x, y) => {
            const at = y * bytesPerRow + x * 4;
            return [...data.subarray(at, at + 4)].map((v) => v / 255);
        };
    }
}
