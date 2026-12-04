import { describe, expect, test } from 'vitest';
import {
    canonicalizeTrackLabel,
    isTrackStatement,
    parseShoreline,
    parseTrackLabel,
    trackNameError,
    trackNameKey,
    withTrackState,
    type SourceSpan,
    type TrackLabel,
} from '@shoreline/lang';

describe('trackLabels', () => {
    const PLAIN: TrackLabel = {
        channel: 0,
        displayName: 'kick',
        group: null,
        mono: false,
        name: 'kick',
        prefixLength: 0,
        state: { mute: false, solo: false },
    };
    const MUTE = { mute: true, solo: false };
    const SOLO = { mute: false, solo: true };
    const BOTH = { mute: true, solo: true };

    test.each<[string, Partial<TrackLabel>]>([
        ['kick', {}],
        // Prefixes
        ['_kick', { prefixLength: 1, state: MUTE }],
        ['s_kick', { prefixLength: 2, state: SOLO }],
        ['S_kick', { prefixLength: 2, state: SOLO }],
        ['s__kick', { prefixLength: 3, state: BOTH }],
        ['S__kick', { prefixLength: 3, state: BOTH }],
        ['_s_kick', { prefixLength: 3, state: BOTH }],
        ['_S_kick', { prefixLength: 3, state: BOTH }],
        // Names
        ['s', { displayName: 's', name: 's' }],
        ['S', { displayName: 'S', name: 'S' }],
        ['x9', { displayName: 'x9', name: 'x9' }],
        ['é', { displayName: 'é', name: 'é' }],
        ['type', { displayName: 'type', name: 'type' }],
        [
            'low_bass_line',
            { displayName: 'low bass line', name: 'low_bass_line' },
        ],
        // Suffixes
        ['kick$0', {}],
        ['kick$2', { channel: 2 }],
        ['kick$62', { channel: 62 }],
        ['kick$0m', { mono: true }],
        ['kick$63m', { channel: 63, mono: true }],
        ['kick$drums', { group: 'drums' }],
        ['kick$my_drums', { group: 'my_drums' }],
        ['kick$é', { group: 'é' }],
        // Both
        [
            '_snare$2',
            {
                channel: 2,
                displayName: 'snare',
                name: 'snare',
                prefixLength: 1,
                state: MUTE,
            },
        ],
        ['S_kick$3m', { channel: 3, mono: true, prefixLength: 2, state: SOLO }],
        ['_S_kick$sc', { group: 'sc', prefixLength: 3, state: BOTH }],
    ])('%s is a track label', (text, parts) => {
        expect(parseTrackLabel(text)).toEqual({ ...PLAIN, ...parts });
    });

    test.each([
        ['kick:  1', 'kick', '', 'kick', null, 'kick:'],
        ['S__kick : 1', 'S__kick', 'S__', 'kick', null, 'S__kick :'],
        ['_kick$3m: 1', '_kick$3m', '_', 'kick', '3m', '_kick$3m:'],
        ['kick$drums: 1', 'kick$drums', '', 'kick', 'drums', 'kick$drums:'],
    ])(
        'the parts of the label in %s are placed',
        (source, label, prefix, name, suffix, head) => {
            const [track] = parseShoreline(source, { cache: false }).program
                .body;
            if (!isTrackStatement(track)) {
                throw new Error('declares no track');
            }
            const text = (span: SourceSpan | null) =>
                span && source.slice(span.start, span.end);
            expect(text(track.label)).toBe(label);
            expect(text(track.prefix)).toBe(prefix);
            expect(text(track.name)).toBe(name);
            expect(text(track.suffix)).toBe(suffix);
            expect(source.slice(0, track.colonEnd)).toBe(head);
        },
    );

    const FORMAT = /is not a track label\. Track labels are name, _name/;

    test.each<[string, RegExp]>([
        // Suffixes
        ['kick$', FORMAT],
        ['kick$2x', FORMAT],
        ['kick$mm2$', FORMAT],
        ['kick$_drums', FORMAT],
        ['kick$s_drums', FORMAT],
        ['kick$S_drums', FORMAT],
        ['kick$b$c', FORMAT],
        ['kick$63', /: a stereo track's channel must be 0-62, got 63$/],
        ['kick$64m', /: a mono track's channel must be 0-63, got 64$/],
        // Names
        ['__lead', FORMAT],
        ['_', FORMAT],
        ['S_', FORMAT],
        ['$2', FORMAT],
        ['_1abc', FORMAT],
        ['S_1abc', FORMAT],
        ['S___x', FORMAT],
        ['_S__x', FORMAT],
        ['S_s_x', /: a track name cannot start with s_ or S_/],
        ['_S_s_x', /: a track name cannot start with s_ or S_/],
    ])('%s is not a track label', (text, message) => {
        expect(parseTrackLabel(text)).toEqual({
            error: expect.stringMatching(message),
        });
        const { program } = parseShoreline(`${text}: $saw(1)`, {
            cache: false,
        });
        expect(program.body.map((n) => n.type)).toEqual(['LabeledStatement']);
    });

    test.each([
        'a\\u0062: $sine(220)',
        'ki\\u{63}k$2: $sine(220)',
        'typ\\u0065: $sine(220)',
    ])('a label written with escapes declares no track: %s', (source) => {
        const parsed = parseShoreline(source, { cache: false });
        expect(parsed.recovered).toBe(false);
        expect(parsed.program.body[0].type).toBe('LabeledStatement');
    });

    test.each([
        ['kick: ($sine(220), $saw(110))', 'TrackStatement'],
        ['kick: (x := 1, $sine(x))', 'TrackStatement'],
        ['kick: (($sine(220), $saw(110)))', 'TrackStatement'],
        ['kick: $sine(220), $saw(110)', 'LabeledStatement'],
        ['kick: ($sine(220)), $saw(110)', 'LabeledStatement'],
        ['kick: const x = 1', 'LabeledStatement'],
        ['kick: class A {}', 'LabeledStatement'],
        ['kick: function f() {}', 'LabeledStatement'],
        ['kick: for (;;) {}', 'LabeledStatement'],
    ])('%s is a %s', (source, type) => {
        const { program, recovered } = parseShoreline(source, {
            cache: false,
        });
        expect(recovered).toBe(false);
        expect(program.body[0].type).toBe(type);
    });

    test.each([
        ['_class', 'class'],
        ['S_function', 'function'],
        ['_enum', 'enum'],
        ['S__await', 'await'],
        ['_let$2', 'let'],
    ])('no prefix makes a track of a reserved word: %s', (label, name) => {
        expect(parseTrackLabel(label)).toHaveProperty('error');
        expect(trackNameError(name)).toMatch(/cannot name a track/);
    });

    test('canonicalizes prefix order', () => {
        expect(canonicalizeTrackLabel('_S_kick$2')).toBe('S__kick$2');
        expect(canonicalizeTrackLabel('s__kick')).toBe('S__kick');
        expect(canonicalizeTrackLabel('s_kick')).toBe('S_kick');
        expect(canonicalizeTrackLabel('_kick')).toBe('_kick');
        expect(withTrackState('kick$2', { mute: true, solo: true })).toBe(
            'S__kick$2',
        );
    });

    test('rewrites only the prefix', () => {
        expect(withTrackState('lead$2', { mute: true, solo: false })).toBe(
            '_lead$2',
        );
        expect(withTrackState('_lead$2', { mute: false, solo: true })).toBe(
            'S_lead$2',
        );
        expect(withTrackState('s_lead$2m', { mute: false, solo: false })).toBe(
            'lead$2m',
        );
        expect(withTrackState('_S_lead', { mute: true, solo: false })).toBe(
            '_lead',
        );
        expect(withTrackState('snare', { mute: false, solo: true })).toBe(
            'S_snare',
        );
    });

    test.each(['low bass line', 'low_bass_line'])(
        'a tap finds the track by %j',
        (name) => {
            expect(trackNameKey(name)).toBe('low_bass_line');
        },
    );

    test.each(['bass', 'bass_line', 'snare2', 'sub'])(
        '%s names a track',
        (name) => {
            expect(trackNameError(name)).toBeNull();
        },
    );

    test.each([
        ['_bass', /cannot start with _/],
        ['S__bass', /cannot start with s_/],
        ['s_bass', /cannot start with s_/],
        ['bass$2', /not a track name/],
        ['2bass', /not a track name/],
        ['bass line', /not a track name/],
        ['', /not a track name/],
        ['let', /cannot name a track/],
        ['class', /cannot name a track/],
        ['typeof', /cannot name a track/],
        ['arguments', /cannot name a track/],
        ['yield', /cannot name a track/],
    ])('%j does not name a track', (name, message) => {
        expect(trackNameError(name)).toMatch(message);
    });

    test.each(
        (
            'abstract accessor any arguments as assert asserts async await ' +
            'bigint boolean break case catch class const constructor continue ' +
            'debugger declare default delete do else enum eval export extends ' +
            'false finally for from function get global if implements import in ' +
            'infer instanceof interface intrinsic is keyof let module namespace ' +
            'never new null number object of out override package private ' +
            'protected public readonly require return satisfies set static ' +
            'string super switch symbol this throw true try type typeof unique ' +
            'unknown using var void while with yield'
        ).split(' '),
    )('%s names a track exactly when its label declares one', (name) => {
        const { program, recovered } = parseShoreline(`${name}: $sine(220)`, {
            cache: false,
        });
        expect(!recovered && isTrackStatement(program.body[0])).toBe(
            trackNameError(name) === null,
        );
    });
});
