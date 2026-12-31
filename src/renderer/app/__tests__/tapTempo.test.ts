import { describe, expect, it } from 'vitest';
import { TapTempo } from '../tapTempo';

/** The BPM after each tap of a run whose beats last `beats` ms. */
function tapped(...beats: number[]): (number | null)[] {
    const tempo = new TapTempo();
    let at = 1000;
    return [tempo.tap(at), ...beats.map((beat) => tempo.tap((at += beat)))];
}

describe('tap tempo', () => {
    it('gives a tempo from the second tap on', () => {
        expect(tapped(500, 500)).toEqual([null, 120, 120]);
    });

    it('averages uneven taps', () => {
        expect(tapped(480, 520, 490, 510).at(-1)).toBe(120);
    });

    it('forgets beats older than the last eight', () => {
        const slow = Array<number>(8).fill(600);
        const fast = Array<number>(8).fill(500);
        expect(tapped(...slow, ...fast).at(-1)).toBe(120);
    });

    it('starts over after a pause', () => {
        expect(tapped(500, 2001, 400)).toEqual([null, 120, null, 150]);
    });

    it.each([
        ['faster', 250, 240],
        ['slower', 1000, 60],
    ])('takes a clearly %s beat at once', (_, beat, bpm) => {
        expect(tapped(500, 500, 500, beat).at(-1)).toBe(bpm);
    });

    it('stays at a tempo a patch can play', () => {
        expect(tapped(20).at(-1)).toBe(999);
        expect(tapped(0).at(-1)).toBeNull();
        expect(tapped(2000).at(-1)).toBe(30);
    });
});
