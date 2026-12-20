import {
    noteVoltages,
    SONG_MIDI_MAX_BINDINGS as ENGINE_SONG_MIDI_MAX_BINDINGS,
    type SongMidiBinding as NativeSongMidiBinding,
    type SongMidiEvent as NativeSongMidiEvent,
} from '@modular/core';
import { describe, expect, expectTypeOf, test } from 'vitest';
import fixture from '../__fixtures__/songMidiMatches.json';
import {
    SONG_MIDI_MAX_BINDINGS,
    bindingMatches,
    midiNoteNumber,
    songMidiBindingSchema,
    songMidiBindingsSchema,
    songMidiEventSchema,
    type SongMidiBinding,
    type SongMidiEvent,
} from '../songMidi';

describe('midiNoteNumber', () => {
    test.each([
        ['c4', 60],
        ['C4', 60],
        ['c-1', 0],
        ['g9', 127],
        ['a4', 69],
        ['c2', 36],
        ['f#3', 54],
        ['eb4', 63],
        ['Bb4', 70],
        ['BB4', 70],
        ['cb4', 59],
        ['b#3', 60],
        [' d3 ', 50],
        ['c', 60],
        ['f#', 66],
    ])('%s is %i', (name, number) => {
        expect(midiNoteNumber(name)).toBe(number);
    });

    test.each(['c', 'f#', 'eb', 'b'])(
        "'%s' without an octave is the note the patch plays for it",
        (name) => {
            const volts = noteVoltages(`${name}:M`)[0];
            expect(midiNoteNumber(name)).toBe(60 + Math.round(volts * 12));
        },
    );

    test('passes note numbers through', () => {
        expect(midiNoteNumber(0)).toBe(0);
        expect(midiNoteNumber(36)).toBe(36);
        expect(midiNoteNumber(127)).toBe(127);
    });

    test.each([
        [128],
        [-1],
        [36.5],
        [Number.NaN],
        ['h2'],
        ['c##4'],
        ['c4.5'],
        [''],
        ['cb-1'],
        ['g#9'],
        ['c10'],
    ])('refuses %s', (note) => {
        expect(() => midiNoteNumber(note)).toThrow(RangeError);
    });
});

describe('song MIDI schemas', () => {
    test('a binding takes a kind and number, and optionally a channel and device', () => {
        expect(
            songMidiBindingSchema.safeParse({ kind: 'note', number: 36 })
                .success,
        ).toBe(true);
        expect(
            songMidiBindingSchema.safeParse({
                kind: 'cc',
                number: 127,
                channel: 16,
                device: 'pad',
            }).success,
        ).toBe(true);
    });

    test.each([
        { kind: 'note', number: 128 },
        { kind: 'note', number: -1 },
        { kind: 'note', number: 1.5 },
        { kind: 'note', number: 1, channel: 0 },
        { kind: 'note', number: 1, channel: 17 },
        { kind: 'note', number: 1, device: '' },
        { kind: 'pitchBend', number: 1 },
    ])('refuses the binding %j', (binding) => {
        expect(songMidiBindingSchema.safeParse(binding).success).toBe(false);
    });

    test("the most bindings a song listens to is the engine's", () => {
        expect(SONG_MIDI_MAX_BINDINGS).toBe(ENGINE_SONG_MIDI_MAX_BINDINGS);
    });

    test(`a song listens to at most ${SONG_MIDI_MAX_BINDINGS} bindings`, () => {
        const binding = { kind: 'note', number: 1 };
        const many = (n: number) => Array.from({ length: n }, () => binding);
        expect(
            songMidiBindingsSchema.safeParse(many(SONG_MIDI_MAX_BINDINGS))
                .success,
        ).toBe(true);
        expect(
            songMidiBindingsSchema.safeParse(many(SONG_MIDI_MAX_BINDINGS + 1))
                .success,
        ).toBe(false);
    });

    test('an event carries its bar, unless no engine stamped it', () => {
        const event: SongMidiEvent = {
            kind: 'press',
            number: 36,
            channel: 10,
            value: 100,
            device: 'Launchpad X',
            bar: 7.25,
        };
        expect(songMidiEventSchema.parse(event)).toEqual(event);
        const { bar: _, ...unstamped } = event;
        expect(songMidiEventSchema.parse(unstamped)).toEqual(unstamped);
        expect(
            songMidiEventSchema.safeParse({ ...event, channel: 0 }).success,
        ).toBe(false);
        expect(
            songMidiEventSchema.safeParse({ ...event, kind: 'tap' }).success,
        ).toBe(false);
    });
});

test('the schemas describe what the native tap takes and sends', () => {
    expectTypeOf<SongMidiBinding>().toEqualTypeOf<NativeSongMidiBinding>();
    expectTypeOf<SongMidiEvent>().toEqualTypeOf<NativeSongMidiEvent>();
});

describe('bindingMatches', () => {
    test.each(fixture.cases.map((c) => [c.why, c] as const))(
        '%s',
        (_why, { binding, event, matches }) => {
            const parsed = songMidiBindingSchema.parse(binding);
            const kind = songMidiEventSchema.shape.kind.parse(event.kind);
            expect(bindingMatches(parsed, { ...event, kind })).toBe(matches);
        },
    );

    test('the fixture covers both outcomes for every field', () => {
        const fields = (b: SongMidiBinding) =>
            [b.channel !== undefined, b.device !== undefined] as const;
        const bindings = fixture.cases.map((c) =>
            songMidiBindingSchema.parse(c.binding),
        );
        expect(bindings.some((b) => fields(b)[0])).toBe(true);
        expect(bindings.some((b) => fields(b)[1])).toBe(true);
        expect(fixture.cases.some((c) => c.matches)).toBe(true);
        expect(fixture.cases.some((c) => !c.matches)).toBe(true);
    });
});
