import { describe, expect, it } from 'vitest';
import { TapClock, TapStream } from './TapStream';

interface Setup {
    sampleRate: number;
    /** Samples per audio callback; the engine finishes samples this many at a time. */
    block: number;
    /** Display refresh rate; the renderer asks for new samples once per frame. */
    frameHz: number;
    /** Time for a request to reach the engine and the answer to come back, in ms. */
    roundTripMs?: number;
    /** Largest random extra delay on top of the round trip, in ms. */
    jitterMs?: number;
}

/**
 * Plays the engine and the renderer against each other for `seconds`. The
 * engine's signal is a ramp (sample i has value i), so the cursor's value is
 * its position in samples. Returns, for each frame, the cursor's value and how
 * far it trails real time, in seconds.
 */
function simulate(setup: Setup, seconds: number) {
    const { sampleRate, block, frameHz } = setup;
    const roundTrip = setup.roundTripMs ?? 1;
    const jitter = setup.jitterMs ?? 0.5;
    const frameMs = 1000 / frameHz;
    const stream = new TapStream();
    const arrivals: { at: number; from: number; to: number }[] = [];
    let pulled = 0;
    let seed = 12345;
    const random = () => {
        seed = (seed * 1664525 + 1013904223) % 4294967296;
        return seed / 4294967296;
    };

    const frames: { value: number; lagSeconds: number }[] = [];
    for (let t = 0; t <= seconds * 1000; t += frameMs) {
        // The renderer asks at the start of the frame; the engine has finished
        // whole blocks up to that moment, and the answer lands a round trip later.
        const finished = Math.floor(((t / 1000) * sampleRate) / block) * block;
        if (finished > pulled) {
            arrivals.push({
                at: t + roundTrip + random() * jitter,
                from: pulled,
                to: finished,
            });
            pulled = finished;
        }
        while (arrivals.length > 0 && arrivals[0].at <= t) {
            const { at, from, to } = arrivals.shift()!;
            const chunk = new Float32Array(to - from);
            for (let i = 0; i < chunk.length; i++) chunk[i] = from + i;
            stream.push(chunk, to, sampleRate, at);
        }
        stream.advance(t);
        const value = stream.value();
        frames.push({
            value,
            lagSeconds:
                (t / 1000) * sampleRate - value > 0
                    ? ((t / 1000) * sampleRate - value) / sampleRate
                    : 0,
        });
    }
    return frames;
}

const analyse = (setup: Setup, seconds = 6, warmupSeconds = 3) => {
    const frames = simulate(setup, seconds);
    const body = frames.slice(Math.floor(warmupSeconds * setup.frameHz));
    const steps = body.slice(1).map((f, i) => f.value - body[i].value);
    const ideal = setup.sampleRate / setup.frameHz;
    return {
        stalls: steps.filter((s) => s <= 0).length,
        smallest: Math.min(...steps) / ideal,
        largest: Math.max(...steps) / ideal,
        lagMs: Math.max(...body.map((f) => f.lagSeconds)) * 1000,
    };
};

describe('TapStream', () => {
    it('reads 0 before any data arrives', () => {
        const stream = new TapStream();
        stream.advance(0);
        expect(stream.value()).toBe(0);
    });

    it.each([
        {
            name: '30 Hz, 512 @ 44.1 kHz',
            sampleRate: 44_100,
            block: 512,
            frameHz: 30,
        },
        {
            name: '144 Hz, 128 @ 48 kHz',
            sampleRate: 48_000,
            block: 128,
            frameHz: 144,
        },
        {
            name: '60 Hz, 1024 @ 96 kHz',
            sampleRate: 96_000,
            block: 1024,
            frameHz: 60,
        },
    ])('moves smoothly with no stalls: $name', (setup) => {
        const result = analyse(setup);
        expect(result.stalls).toBe(0);
        // Every frame moves by about one frame's worth of samples: the cursor
        // eases toward its trail, so even its catch-up stays within 5%.
        expect(result.smallest).toBeGreaterThan(0.95);
        expect(result.largest).toBeLessThan(1.05);
    });

    it.each([
        {
            name: '120 Hz, 512 @ 44.1 kHz',
            sampleRate: 44_100,
            block: 512,
            frameHz: 120,
            limitMs: 35,
        },
        {
            name: '60 Hz, 512 @ 44.1 kHz',
            sampleRate: 44_100,
            block: 512,
            frameHz: 60,
            limitMs: 40,
        },
        {
            name: '144 Hz, 128 @ 48 kHz',
            sampleRate: 48_000,
            block: 128,
            frameHz: 144,
            limitMs: 20,
        },
        {
            name: '75 Hz, 256 @ 48 kHz',
            sampleRate: 48_000,
            block: 256,
            frameHz: 75,
            limitMs: 30,
        },
    ])(
        'trails real time by less than limitMs: $name',
        ({ limitMs, ...setup }) => {
            expect(analyse(setup).lagMs).toBeLessThan(limitMs);
        },
    );

    it('trails less with a smaller audio buffer and a faster display', () => {
        const coarse = analyse({
            sampleRate: 48_000,
            block: 2048,
            frameHz: 60,
        });
        const fine = analyse({ sampleRate: 48_000, block: 128, frameHz: 144 });
        expect(fine.lagMs).toBeLessThan(coarse.lagMs / 2);
        // Even a very coarse buffer, which hands over data in 43 ms bursts, stays smooth.
        expect(coarse.stalls).toBe(0);
    });

    it('stays smooth under transport jitter', () => {
        const result = analyse({
            sampleRate: 48_000,
            block: 512,
            frameHz: 120,
            roundTripMs: 2,
            jitterMs: 6,
        });
        expect(result.stalls).toBe(0);
        expect(result.largest).toBeLessThan(1.4);
    });

    it('widens its trail when a slower batch arrives, then settles back', () => {
        const stream = new TapStream();
        const rate = 48_000;
        let written = 0;
        const send = (at: number, samples: number) => {
            stream.push(
                Float32Array.from({ length: samples }, (_, i) => written + i),
                written + samples,
                rate,
                at,
            );
            written += samples;
        };
        // How many samples the cursor trails the newest one by.
        const lagAt = () => written - stream.value();
        // Steady 8 ms batches...
        for (let t = 0; t <= 2000; t += 8) {
            send(t, 384);
            stream.advance(t);
        }
        const steadyLag = lagAt();
        // ...then one 60 ms gap...
        let t = 2008;
        stream.advance(t);
        t += 60;
        send(t, 60 * 48);
        stream.advance(t);
        // ...and the trail grows so the next such gap cannot run it dry.
        for (let i = 0; i < 100; i++) {
            t += 8;
            send(t, 384);
            stream.advance(t);
        }
        expect(lagAt()).toBeGreaterThan(steadyLag);
        // Once the gap has aged out of the window, the trail shrinks again.
        for (let i = 0; i < 700; i++) {
            t += 8;
            send(t, 384);
            stream.advance(t);
        }
        expect(lagAt()).toBeLessThan(steadyLag * 1.5);
    });

    it('starts over when the sample rate changes', () => {
        const stream = new TapStream();
        stream.push(
            Float32Array.from({ length: 4410 }, (_, i) => i),
            4410,
            44_100,
            0,
        );
        stream.advance(0);
        stream.advance(10);
        expect(stream.value()).toBeGreaterThan(0);
        // Far shorter than the trail, so a cursor kept from the old timeline
        // would still sit among the old samples.
        stream.push(
            Float32Array.from({ length: 64 }, () => 7),
            64,
            48_000,
            20,
        );
        stream.advance(20);
        expect(stream.value()).toBe(7);
    });

    it('interpolates between samples', () => {
        const stream = new TapStream();
        stream.push(Float32Array.from([10, 20]), 2, 48_000, 0);
        stream.advance(0);
        // A hundredth of a millisecond moves the cursor under half a sample.
        stream.advance(0.01);
        expect(stream.value()).toBeGreaterThan(10);
        expect(stream.value()).toBeLessThan(20);
    });

    it('recovers after a stall instead of racing to catch up', () => {
        const stream = new TapStream();
        stream.push(
            Float32Array.from({ length: 48_000 }, (_, i) => i),
            48_000,
            48_000,
            0,
        );
        stream.advance(0);
        stream.advance(10);
        stream.advance(5000);
        const afterStall = stream.value();
        expect(afterStall).toBeGreaterThan(47_000 - 4000);
        expect(afterStall).toBeLessThanOrEqual(47_999);
    });

    it('keeps a short trail when batches resume after the engine stops', () => {
        const stream = new TapStream();
        const sampleRate = 48_000;
        const block = Math.round(sampleRate * 0.016);
        let written = 0;
        let t = 0;
        const run = (ms: number) => {
            for (const end = t + ms; t < end; t += 16) {
                const chunk = Float32Array.from(
                    { length: block },
                    () => written++,
                );
                stream.push(chunk, written, sampleRate, t);
                stream.advance(t);
            }
        };
        const trailMs = () =>
            ((written - 1 - stream.value()) / sampleRate) * 1000;

        run(5000);
        const before = trailMs();
        t += 10_000;
        run(32);
        expect(trailMs()).toBeLessThan(50);
        run(1000);
        expect(trailMs()).toBeLessThan(2 * before);
    });

    it('returns the samples leading up to the cursor, oldest first', () => {
        const stream = new TapStream();
        stream.push(
            Float32Array.from({ length: 4800 }, (_, i) => i),
            4800,
            48_000,
            0,
        );
        stream.advance(0);
        const out = new Float32Array(4);
        stream.recent(out);
        expect(out[3] - out[2]).toBe(1);
        expect(out[1] - out[0]).toBe(1);
    });

    it('pads with silence before the first sample', () => {
        const stream = new TapStream();
        stream.push(Float32Array.from([5, 6]), 2, 48_000, 0);
        stream.advance(0);
        const out = new Float32Array(6);
        stream.recent(out);
        expect(out[0]).toBe(0);
    });

    it('counts the real samples leading up to the cursor', () => {
        const stream = new TapStream();
        expect(stream.available).toBe(0);
        stream.push(Float32Array.from([5, 6]), 2, 48_000, 0);
        stream.advance(0);
        const out = new Float32Array(6);
        stream.recent(out);
        const real = out.slice(out.length - stream.available);
        expect(stream.available).toBeGreaterThan(0);
        expect(real.every((v) => v === 5 || v === 6)).toBe(true);
    });

    it('reports whether any samples have arrived', () => {
        const stream = new TapStream();
        expect(stream.latestEnd).toBeUndefined();
        stream.push([], 0, 48000, 0);
        expect(stream.latestEnd).toBeUndefined();
        stream.push([0.5], 1, 48000, 0);
        expect(stream.latestEnd).toBe(1);
    });

    it('reads every signal on one clock at the same engine position', () => {
        const clock = new TapClock();
        const rate = 48_000;
        const block = 512;
        const x = new TapStream(clock);
        const y = new TapStream(clock);
        let engine = 0;
        let read = { x: 0, y: 0 };
        // Each signal is the engine position itself, so equal values mean the
        // two read the same moment.
        const take = (
            stream: TapStream,
            from: number,
            to: number,
            at: number,
        ) => {
            const kept = Math.max(from, to - 3072);
            stream.push(
                Float32Array.from({ length: to - kept }, (_, i) => kept + i),
                to,
                rate,
                at,
            );
        };
        for (let t = 0; t < 20_000; t += 16) {
            // A render lands between the two reads every few frames, and now
            // and then the display stalls long enough that samples are lost.
            const stall = t % 4000 === 3984 ? 120 : 0;
            t += stall;
            engine = Math.floor((t / 1000) * (rate / block)) * block;
            take(x, read.x, engine, t);
            const later = t % 48 === 0 ? engine + block : engine;
            take(y, read.y, later, t);
            read = { x: engine, y: later };
            clock.advance(t);
            if (x.playing && y.playing) {
                expect(y.value()).toBe(x.value());
                const [rx, ry] = [new Float32Array(256), new Float32Array(256)];
                x.recent(rx);
                y.recent(ry);
                expect(ry).toEqual(rx);
            }
        }
        expect(x.playing && y.playing).toBe(true);
    });

    it.each([96_000, 192_000])(
        'keeps a signal read a block later playing through a long gap at %d Hz',
        (rate) => {
            const clock = new TapClock();
            const block = 512;
            const x = new TapStream(clock);
            const y = new TapStream(clock);
            let read = { x: 0, y: 0 };
            const take = (
                stream: TapStream,
                from: number,
                to: number,
                at: number,
            ) => {
                stream.push(
                    Float32Array.from(
                        { length: to - from },
                        (_, i) => from + i,
                    ),
                    to,
                    rate,
                    at,
                );
            };
            let started = false;
            let nextHiccup = 1000;
            for (let t = 0; t <= 20_000; t += 16) {
                // A 150 ms gap between reads every second, as from patch
                // evaluation, holds the trail near its longest.
                if (t >= nextHiccup) {
                    t += 150;
                    nextHiccup += 1000;
                }
                const engine = Math.floor((t / 1000) * (rate / block)) * block;
                const later = engine + block;
                take(x, read.x, engine, t);
                take(y, read.y, later, t);
                read = { x: engine, y: later };
                clock.advance(t);
                started ||= x.playing && y.playing;
                if (started) {
                    expect(x.playing).toBe(true);
                    expect(y.playing).toBe(true);
                    expect(y.value()).toBe(x.value());
                }
            }
            expect(started).toBe(true);
        },
    );

    it('starts a late signal in step with the others', () => {
        const clock = new TapClock();
        const rate = 48_000;
        const early = new TapStream(clock);
        const late = new TapStream(clock);
        let written = 0;
        const ramp = (length: number) =>
            Float32Array.from({ length }, (_, i) => written - length + i);
        for (let t = 0; t <= 1000; t += 8) {
            written += 384;
            early.push(ramp(384), written, rate, t);
            if (t === 1000) late.push(ramp(128), written, rate, t);
            clock.advance(t);
        }
        // The cursor trails further back than the late signal's first samples.
        expect(late.playing).toBe(false);
        for (let t = 1008; t <= 3000; t += 8) {
            written += 384;
            early.push(ramp(384), written, rate, t);
            late.push(ramp(384), written, rate, t);
            clock.advance(t);
        }
        expect(late.playing).toBe(true);
        expect(late.value()).toBe(early.value());
    });
});
