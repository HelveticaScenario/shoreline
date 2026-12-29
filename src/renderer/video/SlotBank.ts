/// <reference types="@webgpu/types" />
import type { VideoSetting } from '../../shared/video/videoGraph';
import {
    UNIFORM_RESOLUTION_OFFSET,
    UNIFORM_SLOTS_OFFSET,
    UNIFORM_TIME_OFFSET,
} from '../../shared/video/uniformLayout';

/** A size in pixels. */
export interface PixelSize {
    width: number;
    height: number;
}

/** What `setting` is on this frame, given the patch's uniform `slots`. */
export const settingValue = (
    setting: VideoSetting,
    slots: Float32Array,
): number =>
    setting.kind === 'const' ? setting.value : (slots[setting.slot] ?? 0);

/** A pass's part of the uniform buffer, in floats. */
interface Range {
    start: number;
    length: number;
    /** The patch's slot behind each slot of the pass. */
    slots: number[];
}

/**
 * The value of every uniform slot of a patch, and the uniform buffer its
 * passes read them from. Each pass numbers its slots for itself, so each has a
 * range of the buffer into which the values it reads are copied.
 */
export class SlotBank {
    /** Each slot's value, by its number in the patch. */
    readonly values: Float32Array<ArrayBuffer>;
    private readonly buffer: GPUBuffer;
    private readonly ranges: Range[] = [];
    private readonly staged: Float32Array<ArrayBuffer>;

    /** `passes` are the slots each pass reads. */
    constructor(
        private readonly device: GPUDevice,
        slotCount: number,
        passes: number[][],
    ) {
        this.values = new Float32Array(slotCount);
        const aligned = device.limits.minUniformBufferOffsetAlignment / 4;
        let end = 0;
        for (const slots of passes) {
            const start = Math.ceil(end / aligned) * aligned;
            const length =
                UNIFORM_SLOTS_OFFSET +
                Math.max(1, Math.ceil(slots.length / 4)) * 4;
            this.ranges.push({ length, slots, start });
            end = start + length;
        }
        this.staged = new Float32Array(end);
        this.buffer = device.createBuffer({
            size: this.staged.byteLength,
            usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        });
    }

    /** The uniforms of pass `index`, to bind. */
    binding(index: number): GPUBufferBinding {
        const { length, start } = this.ranges[index];
        return { buffer: this.buffer, offset: start * 4, size: length * 4 };
    }

    /** Writes this frame's uniforms: the time in seconds, and the size each pass draws at. */
    write(time: number, sizeOf: (pass: number) => PixelSize): void {
        this.ranges.forEach(({ slots, start }, k) => {
            const { height, width } = sizeOf(k);
            this.staged[start + UNIFORM_TIME_OFFSET] = time;
            this.staged[start + UNIFORM_RESOLUTION_OFFSET] = width;
            this.staged[start + UNIFORM_RESOLUTION_OFFSET + 1] = height;
            slots.forEach((slot, i) => {
                this.staged[start + UNIFORM_SLOTS_OFFSET + i] =
                    this.values[slot];
            });
        });
        this.device.queue.writeBuffer(this.buffer, 0, this.staged);
    }

    destroy(): void {
        this.buffer.destroy();
    }
}
