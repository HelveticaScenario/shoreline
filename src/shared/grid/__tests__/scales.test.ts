import { describe, expect, test } from 'vitest';

import { C_MINOR } from './fixtures';
import {
    DEFAULT_KEY,
    degreeMidi,
    degreeOf,
    inScale,
    isRoot,
    keySpec,
    midiOfDegree,
    readKeySpec,
    rowDegrees,
} from '../scales';

describe('a key', () => {
    test('reads and writes as a scale spec', () => {
        expect(readKeySpec('c(minor)')).toEqual({
            octave: null,
            root: 0,
            scale: 'minor',
        });
        expect(readKeySpec('Eb3( harmonic minor )')).toEqual({
            octave: 3,
            root: 3,
            scale: 'harmonic minor',
        });
        expect(readKeySpec('c3:M7')).toBeNull();
        expect(keySpec({ ...C_MINOR, root: 6 })).toBe('f#(minor)');
        expect(keySpec({ ...C_MINOR, octave: 2, root: 10 })).toBe('bb2(minor)');
    });

    test('plays degree 0 at its root, octave 4 unless written', () => {
        expect(degreeMidi(C_MINOR, 0)).toBe(60);
        expect(degreeMidi(C_MINOR, 2)).toBe(63);
        expect(degreeMidi(C_MINOR, 7)).toBe(72);
        expect(degreeMidi(C_MINOR, -1)).toBe(58);
        expect(degreeMidi({ ...C_MINOR, octave: 2 }, 0)).toBe(36);
    });

    test('writes a note as the degree at or below it, raised to reach it', () => {
        expect(degreeOf(C_MINOR, 63)).toBe('2');
        expect(degreeOf(C_MINOR, 64)).toBe('2+');
        expect(degreeOf(C_MINOR, 48)).toBe('-7');
        expect(degreeOf(C_MINOR, 47)).toBe('-8+');
        for (let midi = 30; midi < 90; midi++) {
            expect(midiOfDegree(C_MINOR, degreeOf(C_MINOR, midi))).toBe(midi);
        }
    });

    test('reads a degree with its marks, and nothing else', () => {
        expect(midiOfDegree(C_MINOR, '4+')).toBe(68);
        expect(midiOfDegree(C_MINOR, '-1-')).toBe(57);
        expect(midiOfDegree(C_MINOR, 'c3')).toBeNull();
    });

    test('knows its notes and root', () => {
        expect(inScale(C_MINOR, 63)).toBe(true);
        expect(inScale(C_MINOR, 64)).toBe(false);
        expect(isRoot(C_MINOR, 36)).toBe(true);
        expect(isRoot(C_MINOR, 37)).toBe(false);
    });

    test('a row of pads climbs a fourth’s worth of its scale', () => {
        expect(rowDegrees(DEFAULT_KEY)).toBe(3);
        expect(rowDegrees({ ...C_MINOR, intervals: [0, 3, 5, 7, 10] })).toBe(2);
    });
});
