/** How long each failure counts. A hang takes 20 s to notice. */
const COUNTS_FOR_MS = { crash: 60_000, hang: 300_000 };

/** How often, and how soon, a process that fails may start again. */
export class RestartLimit {
    /** When each recent failure stops counting. */
    private expiries: number[] = [];

    /** `waits` are those before each restart that recent failures allow. */
    constructor(private readonly waits: readonly number[]) {}

    /** The wait before the next start, or null after too many failures. */
    delayAfter(failure: keyof typeof COUNTS_FOR_MS): number | null {
        const now = Date.now();
        this.expiries = this.expiries.filter((t) => t > now);
        this.expiries.push(now + COUNTS_FOR_MS[failure]);
        return this.waits[this.expiries.length - 1] ?? null;
    }

    reset(): void {
        this.expiries = [];
    }
}
