/** Samples the ring keeps; a power of two so indexing is a mask. */
const RING = 65536;
/**
 * Samples one signal may hold past the clock's end: a read can pick up a later
 * audio callback for one signal than for another.
 */
const LEAD = 16384;
/**
 * The most samples the cursor trails the clock's end by, so it stays within
 * every signal's ring; above 192 kHz this cuts the trail short of `MAX_LATENCY`.
 */
const MAX_TRAIL = RING - LEAD;
/** Shortest and longest the cursor will trail the newest sample, in seconds. */
const MIN_LATENCY = 0.004;
const MAX_LATENCY = 0.25;
/** The trail before any gap between batches has been seen, in seconds. */
const INITIAL_LATENCY = 0.03;
/** How long a gap between batches counts toward the trail, in milliseconds. */
const GAP_WINDOW_MS = 3000;
/** The trail is the widest recent gap, widened by this factor and padding. */
const GAP_MARGIN = 1.2;
const GAP_PADDING = 0.002;
/** Largest speed-up or slow-down the cursor applies to reach its trail. */
const MAX_RATE_ADJUST = 0.1;
/** A gap this long between reads is a stall; the cursor jumps instead of racing. */
const STALL_SECONDS = 0.25;

/**
 * The one cursor every signal a shader reads is played at, as an engine
 * position: an XY scope pairs `x` and `y` sample by sample, so both are read
 * at the same position, however their batches arrive or whichever loses
 * samples. The cursor trails the newest sample by at least the longest recent
 * gap between batches, since it consumes audio while it waits for the next.
 * The gap already contains the audio buffer size, the display's refresh rate
 * and any transport jitter, so nothing about them is assumed.
 */
export class TapClock {
    private rate = 0;
    private lastArrivalMs = -1;
    private gaps: { at: number; gap: number }[] = [];
    /** The engine head last seen, and where it unwraps to. */
    private lastHead = 0;
    private lastPosition: number | undefined;
    /** Position of the first sample since the clock started; the cursor never reads before it. */
    private first = 0;
    /**
     * One past the newest position every signal of the latest read holds. One
     * signal can be read a render later than another, so the cursor stops
     * short of the newest samples only some of them hold.
     */
    private end: number | undefined;
    /** `end` before the latest read, and that read's time. */
    private endBefore: number | undefined;
    private readMs = -1;
    /** Fractional engine position the signals are read at; undefined before it starts. */
    private at: number | undefined;
    private lastMs = 0;

    /** The cursor's engine position, or undefined before it starts. */
    get cursor(): number | undefined {
        return this.at;
    }

    /** How many samples the cursor trails the newest one by; undefined before it starts. */
    get backlog(): number | undefined {
        return this.at === undefined || this.end === undefined
            ? undefined
            : this.end - this.at;
    }

    /**
     * The position an engine `head` (one past a batch's newest sample, a
     * wrapping 32-bit count) stands for, unwrapped near the last head seen so
     * positions keep counting up.
     */
    unwrap(head: number): number {
        const position =
            this.lastPosition === undefined
                ? head
                : this.lastPosition + ((head - this.lastHead) | 0);
        this.lastHead = head;
        this.lastPosition = position;
        return position;
    }

    /**
     * Records a batch of positions `start` to `end` arriving at `nowMs`;
     * batches of one read share a time.
     */
    arrive(nowMs: number, start: number, end: number): void {
        if (this.end === undefined) this.first = start;
        if (nowMs !== this.readMs) {
            this.readMs = nowMs;
            this.endBefore = this.end;
            this.end = end;
        } else {
            this.end = Math.min(this.end ?? end, end);
        }
        this.end = Math.max(this.endBefore ?? this.end, this.end);
        if (nowMs === this.lastArrivalMs) return;
        // A gap as long as a stall is the engine stopping or the display
        // pausing, not how batches arrive, and would hold the trail at its
        // longest for the whole window.
        const gap = nowMs - this.lastArrivalMs;
        if (this.lastArrivalMs >= 0 && gap <= STALL_SECONDS * 1000) {
            this.gaps.push({ at: nowMs, gap });
        }
        this.lastArrivalMs = nowMs;
    }

    /**
     * Caps `end` so the shared cursor never outruns an active stream that did
     * not receive a new chunk in the latest pull.
     */
    capEnd(limit: number): void {
        if (this.end !== undefined && limit < this.end) {
            this.end = Math.max(this.endBefore ?? limit, limit);
        }
    }

    /** How far the cursor should trail the newest sample, in seconds. */
    latency(nowMs: number): number {
        const cutoff = nowMs - GAP_WINDOW_MS;
        while (this.gaps.length > 0 && this.gaps[0].at < cutoff) {
            this.gaps.shift();
        }
        if (this.gaps.length === 0) return INITIAL_LATENCY;
        let widest = 0;
        for (const { gap } of this.gaps) widest = Math.max(widest, gap);
        return Math.min(
            MAX_LATENCY,
            Math.max(MIN_LATENCY, (widest / 1000) * GAP_MARGIN + GAP_PADDING),
        );
    }

    /**
     * Moves the cursor to the wall-clock time `nowMs`, at the sample rate,
     * sped up or slowed a little to hold its trail. Moving again to the same
     * time does nothing, so every signal may ask.
     */
    advance(nowMs: number): void {
        if (this.end === undefined || this.rate <= 0) return;
        if (this.at !== undefined && nowMs === this.lastMs) return;
        const target = Math.min(MAX_TRAIL, this.latency(nowMs) * this.rate);
        const seconds = (nowMs - this.lastMs) / 1000;
        this.lastMs = nowMs;
        const restart = () => {
            this.at = Math.max(this.first, this.end! - target);
        };
        if (this.at === undefined || seconds > STALL_SECONDS || seconds < 0) {
            restart();
            return;
        }

        const backlog = this.end - this.at;
        const error = (backlog - target) / target;
        const speed =
            1 +
            Math.min(
                MAX_RATE_ADJUST,
                Math.max(-MAX_RATE_ADJUST, error * MAX_RATE_ADJUST),
            );
        this.at += seconds * this.rate * speed;
        if (this.end - this.at > 4 * target) restart();
        this.at = Math.min(
            this.end - 1,
            Math.max(this.end - MAX_TRAIL, this.first, this.at),
        );
    }

    /** Starts over from the next sample to arrive, as when the engine starts playing again. */
    restart(): void {
        this.lastPosition = undefined;
        this.end = undefined;
        this.endBefore = undefined;
        this.readMs = -1;
        this.at = undefined;
    }

    /** Sets the sample rate, starting over when it is another. */
    setRate(sampleRate: number): void {
        if (sampleRate === this.rate) return;
        this.rate = sampleRate;
        this.lastArrivalMs = -1;
        this.gaps = [];
        this.restart();
    }
}

/**
 * Plays an audio-rate signal back against the display clock. The engine hands
 * samples over in bursts, one audio callback at a time, and the renderer picks
 * them up once per display frame, so "the newest sample" moves in jumps. The
 * signal is read at its `TapClock`'s cursor instead, which advances smoothly
 * at the sample rate, and each sample is kept at its engine position, so every
 * signal on one clock reads the same moment.
 */
export class TapStream {
    private readonly ring = new Float32Array(RING);
    /** Positions of the oldest sample kept and one past the newest; undefined before data. */
    private start: number | undefined;
    private end: number | undefined;
    private rate = 0;

    constructor(private readonly clock = new TapClock()) {}

    /** Whether any samples have arrived. */
    get hasData(): boolean {
        return this.end !== undefined;
    }

    /** One past the newest engine position this stream holds, if any. */
    get latestEnd(): number | undefined {
        return this.end;
    }

    /** Whether the cursor has reached this signal's samples. */
    get playing(): boolean {
        const cursor = this.clock.cursor;
        return (
            cursor !== undefined &&
            this.start !== undefined &&
            Math.floor(cursor) >= this.start
        );
    }

    /**
     * Appends samples oldest first, which arrived at `nowMs`. `head` is one past
     * the engine position of the newest, wrapping at 32 bits. Samples skipped
     * since the last batch leave a gap, and only what follows it is kept.
     */
    push(
        samples: ArrayLike<number>,
        head: number,
        sampleRate: number,
        nowMs: number,
    ): void {
        if (sampleRate !== this.rate) this.reset(sampleRate);
        if (samples.length === 0) return;
        const end = this.clock.unwrap(head);
        const start = end - samples.length;
        if (this.end === undefined || start > this.end) this.start = start;
        for (let i = 0; i < samples.length; i++) {
            this.ring[(start + i) & (RING - 1)] = samples[i];
        }
        this.end = Math.max(this.end ?? end, end);
        this.start = Math.max(this.start!, this.end - RING + 1);
        this.clock.arrive(nowMs, start, end);
    }

    /** Moves the clock's cursor to the wall-clock time `nowMs`. */
    advance(nowMs: number): void {
        this.clock.advance(nowMs);
    }

    /** The sample at `position`: silence before the first, the newest past the last. */
    private at(position: number): number {
        if (this.start === undefined || position < this.start) return 0;
        return this.ring[Math.min(position, this.end! - 1) & (RING - 1)];
    }

    /** The signal at the cursor, interpolated between samples; 0 before it plays. */
    value(): number {
        const cursor = this.clock.cursor;
        if (!this.playing || cursor === undefined) return 0;
        const i = Math.floor(cursor);
        const fraction = cursor - i;
        const a = this.at(i);
        return a + (this.at(i + 1) - a) * fraction;
    }

    /** How many samples lead up to the cursor, counting the one at it. */
    get available(): number {
        const cursor = this.clock.cursor;
        if (!this.playing || cursor === undefined) return 0;
        return Math.min(Math.floor(cursor), this.end! - 1) - this.start! + 1;
    }

    /**
     * Fills `into` with the samples leading up to the cursor, oldest first;
     * anything before the first sample reads as silence.
     */
    recent(into: Float32Array): void {
        const cursor = this.clock.cursor;
        if (!this.playing || cursor === undefined) {
            into.fill(0);
            return;
        }
        const last = Math.floor(cursor);
        for (let k = 0; k < into.length; k++) {
            into[k] = this.at(last - into.length + 1 + k);
        }
    }

    /** Forgets everything: samples at another rate are on another timeline. */
    private reset(sampleRate: number): void {
        this.rate = sampleRate;
        this.start = undefined;
        this.end = undefined;
        this.clock.setRate(sampleRate);
    }
}
