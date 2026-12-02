import { describe, expect, test } from 'vitest';
import {
    computeAutoRange,
    formatFrequencyWithNote,
    formatTimebase,
    formatVoltageTick,
} from '../scopeAutoRange';

describe('computeAutoRange', () => {
    test('fits observed bipolar and unipolar signals to snapped steps', () => {
        expect(
            computeAutoRange({
                bounds: null,
                isGateOrTrig: false,
                max: 4.5,
                min: -4.5,
            }),
        ).toEqual([-5, 5]);

        expect(
            computeAutoRange({
                bounds: null,
                isGateOrTrig: false,
                max: 0.8,
                min: -0.7,
            }),
        ).toEqual([-1, 1]);

        expect(
            computeAutoRange({
                bounds: null,
                isGateOrTrig: false,
                max: 4.8,
                min: 0,
            }),
        ).toEqual([0, 5]);

        expect(
            computeAutoRange({
                bounds: null,
                isGateOrTrig: false,
                max: 14,
                min: -12,
            }),
        ).toEqual([-20, 20]);
    });

    test('fits gate/trigger outputs to [0, 5] or larger snapped peak', () => {
        expect(
            computeAutoRange({
                bounds: null,
                isGateOrTrig: true,
                max: 0,
                min: 0,
            }),
        ).toEqual([0, 5]);

        expect(
            computeAutoRange({
                bounds: null,
                isGateOrTrig: true,
                max: 8,
                min: 0,
            }),
        ).toEqual([0, 10]);
    });

    test('falls back to settled bounds or [-5, 5] when silent', () => {
        expect(
            computeAutoRange({
                bounds: [0, 1],
                isGateOrTrig: false,
                max: 0,
                min: 0,
            }),
        ).toEqual([0, 1]);

        expect(
            computeAutoRange({
                bounds: [-10, 10],
                isGateOrTrig: false,
                max: 0,
                min: 0,
            }),
        ).toEqual([-10, 10]);

        expect(
            computeAutoRange({
                bounds: null,
                isGateOrTrig: false,
                max: 0,
                min: 0,
            }),
        ).toEqual([-5, 5]);
    });
});

describe('scope diagnostic formatters', () => {
    test('formatFrequencyWithNote formats audio notes in pianoroll mini-notation and leaves sub-audio Hz plain', () => {
        expect(formatFrequencyWithNote(440)).toBe('440.0 Hz · a4');
        expect(formatFrequencyWithNote(261.63)).toBe('261.6 Hz · c4');
        expect(formatFrequencyWithNote(1500)).toBe('1.50 kHz · f#6');
        expect(formatFrequencyWithNote(2)).toBe('2.00 Hz');
    });

    test('formatTimebase prefers musical labels and scales units cleanly', () => {
        expect(formatTimebase(2000, '1 bar')).toBe('1 bar');
        expect(formatTimebase(0.5)).toBe('0.5 ms');
        expect(formatTimebase(20)).toBe('20 ms');
        expect(formatTimebase(1500)).toBe('1.5 s');
    });

    test('formatVoltageTick formats ticks compactly', () => {
        expect(formatVoltageTick(0)).toBe('0v');
        expect(formatVoltageTick(5)).toBe('5.0v');
        expect(formatVoltageTick(0.25)).toBe('0.25v');
    });
});
