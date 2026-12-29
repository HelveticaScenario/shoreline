import { describe, expect, test } from 'vitest';
import {
    buildScopes,
    SendsReader,
    sendsPlaceAt,
    type TrackKind,
} from '@shoreline/lang';
import { strictParse } from './strictParse';

const KINDS = new Map<string, TrackKind>([
    ['bus', 'bus'],
    ['bus2', 'bus'],
    ['drums', 'group'],
    ['kick', 'track'],
    ['odd', 'unknown'],
    ['pic', 'video'],
]);

const TRACKS = [...KINDS.keys()].map((name) => `${name}: $saw(1)\n`).join('');

/** The place in `lead`'s `sends` of the first `at` in `lead`'s line. */
function placed(line: string, at: string) {
    const source = `${TRACKS}${line}`;
    const start = source.indexOf(at, source.indexOf('lead:'));
    const program = strictParse(source);
    const place = sendsPlaceAt(program, { end: start + at.length, start });
    const reader = new SendsReader(buildScopes(program), KINDS);
    return { place, reader, source };
}

const lead = (sends: string) => `lead: $saw(1).track({ sends: ${sends} })`;

/** What is blamed for an error at `at` in the `sends` option `sends`, each
 *  part apart by a comma. */
function blamed(sends: string, at = 'sends', before = ''): string | null {
    const line = `${before}${lead(sends)}`;
    const { place, reader, source } = placed(line, at);
    const blames = place ? reader.blame(place) : [];
    if (blames.length === 0) {
        return null;
    }
    return blames
        .map(({ end, isLevel, isVague, start }) =>
            [source.slice(start, end), isLevel && 'level', isVague && 'vague']
                .filter(Boolean)
                .join(' '),
        )
        .join(', ');
}

describe('where an error stands in a sends option', () => {
    test.each([
        ['sends', null],
        ['[kick, 2]', '[kick, 2]'],
        ['kick', 'kick'],
        ['bus', 'bus'],
        ['2', '2'],
    ])('%s', (at, text) => {
        const { place, source } = placed(lead('[[kick, 2], (bus)]'), at);
        expect(place).not.toBeNull();
        const part = place!.part;
        expect(part && source.slice(part.start, part.end)).toBe(text);
    });

    test.each([
        ['another option', 'lead: $saw(1).track({ gain: kick })', 'kick'],
        ['a call in a send', lead('[f(kick), 2]'), 'kick'],
        ['a longer range than any send', lead('[kick, 2]'), 'kick, 2'],
    ])('not %s', (_name, line, at) => {
        expect(placed(line, at).place).toBeNull();
    });
});

describe('what is blamed for an error on the option', () => {
    test.each([
        ['kick', 'kick'],
        ['drums', 'drums'],
        ['(kick)', 'kick'],
        ['[[bus, 2], (kick)]', 'kick'],
        ['2', '2'],
        ['pic', 'pic'],
        ['[pic, 2]', 'pic'],
        ['$saw(1)', '$saw(1)'],
        ['$saw(1).amp(2)', '$saw(1).amp(2)'],
        ['[bus, kick]', 'kick level'],
        ['[kick, 2]', 'kick'],
        ['[[bus, 2], [kick, 2]]', 'kick'],
        ['[bus, bus2, drums]', 'drums'],
        ['[[bus, bus2]]', 'bus2 level'],
        ['[[bus, kick]]', 'kick level'],
        ['[[bus]]', '[bus]'],
        ['[[bus, 1, 2]]', '[bus, 1, 2]'],
        ['[kick, drums]', 'kick, drums level'],
        ['[[kick, 2], bus, [bus2, kick], 3]', 'kick, kick level, 3'],
    ])('%s blames %s', (sends, blame) => {
        expect(blamed(sends)).toBe(blame);
    });

    test.each([
        'bus',
        '[bus, 2]',
        '[bus, bus2]',
        '[[bus, $sine(1)], bus2]',
        '[[bus, ...more]]',
        'odd',
        'other',
        'f(1)',
    ])('%s blames nothing', (sends) => {
        expect(blamed(sends)).toBeNull();
    });
});

describe('what is blamed for an error on a part', () => {
    test.each([
        // The wrong part inside it, and every other.
        ['[[kick, 2], drums]', '[kick, 2]', 'kick, drums'],
        ['[[kick, 2], drums]', 'drums', 'kick, drums'],
        // The wrong parts, when the one tsc names is right.
        ['[bus, bus2, kick]', 'bus', 'kick'],
        ['[kick, bus, 2]', 'bus', 'kick, 2'],
        // All of the option, when no part is known to be wrong.
        ['[bus, other]', 'bus', '[bus, other] vague'],
        // Nothing beside a part that may be wrong itself.
        ['[other, kick]', 'other', null],
    ])('%s at %s: %s', (sends, at, blame) => {
        expect(blamed(sends, at)).toBe(blame);
    });
});

describe('a name a send is written by', () => {
    test.each([
        ['a constant', 'const s = kick\n', 's'],
        ['a constant of a constant', 'const t = kick\nconst s = t\n', 's'],
    ])('%s is followed', (_name, before, blame) => {
        expect(blamed('s', 'sends', before)).toBe(blame);
    });

    test.each([
        ['a constant with a written type', 'const s: any = kick\n'],
        ['a let', 'let s = kick\n'],
        ['constants that are each other', 'const s = t\nconst t = s\n'],
        ['a function of its own', 'function s() {}\n'],
    ])('%s is not', (_name, before) => {
        expect(blamed('s', 'sends', before)).toBeNull();
    });

    test('a module the patch gives its own value may be anything', () => {
        expect(
            blamed('$saw(1)', 'sends', 'const $saw = (x) => bus\n'),
        ).toBeNull();
    });
});

describe('whether tsc looked for the wrong thing', () => {
    test.each([
        ['the bus of a pair', '[[bus, $saw(1)], bus2]', 'bus', true],
        ['any part, when one is wrong', '[bus, kick]', 'bus', true],
        ['a level', '[[bus, odd], bus2]', 'odd', false],
        ['the whole of a right option', 'bus', 'sends', false],
    ])('%s: %s', (_name, sends, at, expected) => {
        const { place, reader } = placed(lead(sends), at);
        expect(reader.isMistaken(place!)).toBe(expected);
    });
});
