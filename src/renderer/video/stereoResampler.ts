/**
 * Stateful streaming linear resampler for interleaved stereo Float32 PCM.
 * Used when the audio engine sample rate (e.g. 44.1 kHz or 96 kHz) differs
 * from the video container's audio encoder rate (e.g. 48 kHz for Opus).
 */
export class StereoResampler {
    private readonly ratio: number;
    private hasPrev = false;
    private prevL = 0;
    private prevR = 0;
    /** Fractional input frame position relative to the start of the next chunk. */
    private phase = 0;

    constructor(
        public readonly inputRate: number,
        public readonly outputRate: number,
    ) {
        if (inputRate <= 0 || outputRate <= 0) {
            throw new Error(
                `Invalid sample rates: ${inputRate} -> ${outputRate}`,
            );
        }
        this.ratio = inputRate / outputRate;
    }

    /** Resample interleaved stereo `input` (`[L0, R0, L1, R1, ...]`). */
    process(input: Float32Array): Float32Array {
        const inFrames = Math.floor(input.length / 2);
        if (inFrames === 0) {
            return new Float32Array(0);
        }
        if (this.inputRate === this.outputRate) {
            return input.length === inFrames * 2
                ? input
                : input.subarray(0, inFrames * 2);
        }

        // Compute how many output frames fall inside [0, inFrames - 1]
        // (using `prev` at index -1 when `phase < 0`).
        const maxPos = inFrames - 1;
        if (this.phase > maxPos) {
            this.phase -= inFrames;
            this.prevL = input[(inFrames - 1) * 2];
            this.prevR = input[(inFrames - 1) * 2 + 1];
            this.hasPrev = true;
            return new Float32Array(0);
        }

        const outFrames = Math.floor((maxPos - this.phase) / this.ratio) + 1;
        const output = new Float32Array(outFrames * 2);

        let pos = this.phase;
        for (let i = 0; i < outFrames; i++) {
            const idx = Math.floor(pos);
            const frac = pos - idx;
            let l0: number;
            let r0: number;
            if (idx < 0) {
                l0 = this.hasPrev ? this.prevL : input[0];
                r0 = this.hasPrev ? this.prevR : input[1];
            } else {
                l0 = input[idx * 2];
                r0 = input[idx * 2 + 1];
            }
            const nextIdx = Math.min(idx + 1, inFrames - 1);
            const l1 = input[nextIdx * 2];
            const r1 = input[nextIdx * 2 + 1];

            output[i * 2] = l0 + (l1 - l0) * frac;
            output[i * 2 + 1] = r0 + (r1 - r0) * frac;
            pos += this.ratio;
        }

        this.phase = pos - inFrames;
        this.prevL = input[(inFrames - 1) * 2];
        this.prevR = input[(inFrames - 1) * 2 + 1];
        this.hasPrev = true;
        return output;
    }
}
