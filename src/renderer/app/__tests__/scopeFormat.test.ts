import { describe, expect, test } from 'vitest';
import {
    formatFrequencyWithNote,
    formatTimebase,
    formatVoltageTick,
} from '../scopeFormat';

describe('scope diagnostic formatters', () => {
    test('formatFrequencyWithNote formats audio notes in pianoroll mini-notation and leaves sub-audio Hz plain', () => {
        expect(formatFrequencyWithNote(440)).toBe('440.0 Hz · a4');
        expect(formatFrequencyWithNote(261.63)).toBe('261.6 Hz · c4');
        expect(formatFrequencyWithNote(1500)).toBe('1.50 kHz · f#6');
        expect(formatFrequencyWithNote(2)).toBe('2.00 Hz');
    });

    test('formatTimebase scales units cleanly', () => {
        expect(formatTimebase(2000)).toBe('2 s');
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
