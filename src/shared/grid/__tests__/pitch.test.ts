import { describe, expect, test } from 'vitest';

import { isBlackKey, midiOf, noteName, spellsFlats } from '../pitch';

describe('midiOf', () => {
    test('reads a note with its octave, 4 when left out', () => {
        expect(midiOf('c4')).toBe(60);
        expect(midiOf('c')).toBe(60);
        expect(midiOf('a4')).toBe(69);
        expect(midiOf('C3')).toBe(48);
        expect(midiOf('c-1')).toBe(0);
    });

    test('reads every spelling of an accidental', () => {
        expect(midiOf('f#2')).toBe(42);
        expect(midiOf('fs2')).toBe(42);
        expect(midiOf('eb3')).toBe(51);
        expect(midiOf('ef3')).toBe(51);
        expect(midiOf('eb')).toBe(63);
    });

    test('gives a chord symbol’s root', () => {
        expect(midiOf('c3:M7')).toBe(48);
    });

    test('is null for anything that is not a note', () => {
        expect(midiOf('x')).toBeNull();
        expect(midiOf('60')).toBeNull();
        expect(midiOf('bd')).toBeNull();
        expect(midiOf('c3x')).toBeNull();
    });
});

describe('noteName', () => {
    test('spells sharps, or flats when asked', () => {
        expect(noteName(60)).toBe('c4');
        expect(noteName(61)).toBe('c#4');
        expect(noteName(61, true)).toBe('db4');
        expect(noteName(0)).toBe('c-1');
    });

    test('names a note midiOf reads back', () => {
        for (let midi = 0; midi < 128; midi++) {
            expect(midiOf(noteName(midi))).toBe(midi);
            expect(midiOf(noteName(midi, true))).toBe(midi);
        }
    });
});

describe('spellsFlats', () => {
    test('finds a flat note however it ends', () => {
        expect(spellsFlats('c3 eb3 g3')).toBe(true);
        expect(spellsFlats('bb')).toBe(true);
        expect(spellsFlats("[c3,eb3]'3")).toBe(true);
        expect(spellsFlats('<ab2 c3>')).toBe(true);
    });

    test('ignores sharps, naturals and words with a b in them', () => {
        expect(spellsFlats('c3 e3 g3')).toBe(false);
        expect(spellsFlats('c#3 f#3')).toBe(false);
        expect(spellsFlats('bd sd')).toBe(false);
        expect(spellsFlats('b3')).toBe(false);
    });
});

describe('isBlackKey', () => {
    test('picks the five black keys of each octave', () => {
        const black = Array.from({ length: 12 }, (_, k) => k).filter((k) =>
            isBlackKey(60 + k),
        );
        expect(black).toEqual([1, 3, 6, 8, 10]);
        expect(isBlackKey(-11)).toBe(true);
        expect(isBlackKey(-12)).toBe(false);
    });
});
