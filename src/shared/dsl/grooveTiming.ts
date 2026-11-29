import { mod } from './sliderUnits';

/** Groove template; mirrors Rust `GrooveTemplate` (camelCase). */
export interface GrooveTemplate {
    timing: number[];
    velocity?: number[];
    grid?: number;
    amount?: number;
    velocityAmount?: number;
    random?: number;
    seed?: number;
}

const U64 = (1n << 64n) - 1n;

/** Grid steps per cycle of `template`. */
export function gridOf(template: GrooveTemplate): number {
    return template.grid ?? 16;
}

/**
 * Rust's `hash_bipolar`: a value in `[-1, 1)` from `seed` and `index`
 * (SplitMix64), so a groove's random offsets land where the engine's do.
 */
function hashBipolar(seed: bigint, index: bigint): number {
    let z = ((index ^ seed) + 0x9e3779b97f4a7c15n) & U64;
    z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & U64;
    z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & U64;
    z ^= z >> 31n;
    return (Number(z >> 11n) / 2 ** 53) * 2 - 1;
}

/** Where grid step `k` of `template` sits, in steps of straight time. */
function breakpoint(template: GrooveTemplate, k: number): number {
    const { timing, amount = 1, random = 0, seed = 0 } = template;
    let offset = amount * timing[mod(k, timing.length)];
    if (random !== 0) {
        const salted = (BigInt(seed) << 32n) | 0x5eedn;
        offset += random * hashBipolar(salted, BigInt.asUintN(64, BigInt(k)));
    }
    return k + offset;
}

/**
 * The straight clock position, in cycles, at which `template` brings the
 * grooved position `grooved` round: where a note written at `grooved`
 * starts. The inverse of the engine's groove warp.
 */
export function straightTimeOf(
    template: GrooveTemplate,
    grooved: number,
): number {
    const grid = gridOf(template);
    const steps = grooved * grid;
    const k = Math.floor(steps);
    const from = breakpoint(template, k);
    const to = breakpoint(template, k + 1);
    return (from + (steps - k) * (to - from)) / grid;
}
