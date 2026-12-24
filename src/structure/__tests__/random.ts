/** Repeatable random choices, so a failing seed can be run again. */
export class Random {
    constructor(private state: number) {}

    next(): number {
        this.state = (this.state + 0x6d2b79f5) | 0;
        let t = Math.imul(this.state ^ (this.state >>> 15), 1 | this.state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
    }

    below(limit: number): number {
        return Math.floor(this.next() * limit);
    }

    pick<T>(from: readonly T[]): T {
        return from[this.below(from.length)];
    }

    chance(odds: number): boolean {
        return this.next() < odds;
    }
}

/**
 * The seeds a random test runs. `FUZZ_SEEDS` and `FUZZ_FROM` run more of them,
 * or a part of them beside others.
 */
export function seeds(count: number): number[] {
    const from = Number(process.env.FUZZ_FROM ?? 0);
    const length = Number(process.env.FUZZ_SEEDS ?? count);
    return Array.from({ length }, (_, i) => from + i);
}
