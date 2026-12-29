import { describe, expect, test } from 'vitest';

import {
    computeTrackBlendEdit,
    computeTrackOptionEdit,
    parseShoreline,
} from '@shoreline/lang';
import {
    VIDEO_BLENDS,
    VIDEO_LEVELS,
    type VideoLevel,
} from '../../../shared/video/videoMix';
import { CODE_STYLE } from './codeStyle';
import { applied, edited, PROPS, trackAnchor } from './trackEdits';

type Blend = (typeof VIDEO_BLENDS)[number];

const levelEdit = (
    source: string,
    level: VideoLevel,
    value: number | null,
    fromTrack = false,
    style = CODE_STYLE,
) =>
    computeTrackOptionEdit(
        source,
        trackAnchor(source, 'lead'),
        'lead',
        level,
        value,
        fromTrack,
        style,
    );

const blendEdit = (
    source: string,
    blend: Blend | null,
    fromTrack = false,
    style = CODE_STYLE,
) =>
    computeTrackBlendEdit(
        source,
        trackAnchor(source, 'lead'),
        'lead',
        blend,
        fromTrack,
        style,
    );

const withLevel = (...args: Parameters<typeof levelEdit>) =>
    applied(args[0], levelEdit(...args));

const withBlend = (...args: Parameters<typeof blendEdit>) =>
    applied(args[0], blendEdit(...args));

describe.each(VIDEO_LEVELS)('the level `%s` of a picture', (level) => {
    test.each([
        ['$v.osc(10)', `$v.osc(10).track({ ${level}: 0.25 })`],
        ['$v.time', `$v.time.track({ ${level}: 0.25 })`],
        ['$v.osc(10).track()', `$v.osc(10).track({ ${level}: 0.25 })`],
        [
            "$v.osc(10).track({ blend: 'add' })",
            `$v.osc(10).track({ blend: 'add', ${level}: 0.25 })`,
        ],
        [
            `$v.osc(10).track({ ${level}: -1, blend: 'add' })`,
            `$v.osc(10).track({ ${level}: 0.25, blend: 'add' })`,
        ],
        [
            `$v.osc(10).track({ '${level}': 1 })`,
            `$v.osc(10).track({ '${level}': 0.25 })`,
        ],
        [
            `$v.osc(10).track({\n    blend: 'add', // glow\n})`,
            `$v.osc(10).track({\n    blend: 'add', // glow\n    ${level}: 0.25,\n})`,
        ],
        [
            'on ? $v.osc(10) : $v.noise()',
            `(on ? $v.osc(10) : $v.noise()).track({ ${level}: 0.25 })`,
        ],
    ])('is set on %s', (value, expected) => {
        for (const label of ['lead', 'lead$1', '_lead', 'S__lead$2']) {
            const set = withLevel(`${label}: ${value}\nb: c`, level, 0.25);
            expect(set).toBe(`${label}: ${expected}\nb: c`);
            expect(parseShoreline(set!).diagnostics).toEqual([]);
        }
    });

    test('goes, and an empty `.track()` with it', () => {
        const only = `lead: $v.osc(10).track({ ${level}: 1 })`;
        expect(withLevel(only, level, null)).toBe('lead: $v.osc(10)');

        const beside = `lead: $v.osc(10).track({ ${level}: 1, blend: 'add' })`;
        expect(withLevel(beside, level, null)).toBe(
            "lead: $v.osc(10).track({ blend: 'add' })",
        );
    });

    test.each([
        `$v.osc(10).track({ ${level}: $sine('1hz') })`,
        `$v.osc(10).track({ ${level}: $slider('amount', 1, 0, 1) })`,
        `$v.osc(10).track({ ${level}: amount })`,
        `$v.osc(10).track({ ${level} })`,
        '$v.osc(10).track(look)',
    ])('is not written over in %s', (value) => {
        expect(withLevel(`lead: ${value}`, level, 0.25)).toBeNull();
        expect(withLevel(`lead: ${value}`, level, null)).toBeNull();
    });

    test('a picture that has none loses none', () => {
        expect(withLevel('lead: $v.osc(10)', level, null)).toBeNull();
    });
});

describe('the blend of a picture', () => {
    test.each(VIDEO_BLENDS)('%s is written as its name', (blend) => {
        expect(withBlend('lead: $v.osc(10)', blend)).toBe(
            `lead: $v.osc(10).track({ blend: '${blend}' })`,
        );
    });

    test.each(["'", '"', '`'] as const)('is written in %s quotes', (quote) => {
        const style = { ...CODE_STYLE, quote };
        const set = `lead: $v.osc(10).track({ blend: ${quote}add${quote} })`;
        expect(withBlend('lead: $v.osc(10)', 'add', false, style)).toBe(set);
        expect(withBlend('lead: $v.osc(10).track()', 'add', false, style)).toBe(
            set,
        );
        // One that is there keeps its own quotes.
        expect(withBlend(set, 'softLight')).toBe(
            `lead: $v.osc(10).track({ blend: ${quote}softLight${quote} })`,
        );
    });

    test('is written beside the other options, in their layout', () => {
        expect(
            withBlend('lead: $v.osc(10).track({ opacity: 0.5 })', 'add'),
        ).toBe("lead: $v.osc(10).track({ opacity: 0.5, blend: 'add' })");
        expect(withBlend('lead: $v.osc(10).track({\n  x: 1,\n})', 'add')).toBe(
            "lead: $v.osc(10).track({\n  x: 1,\n  blend: 'add',\n})",
        );
    });

    test('goes, and an empty `.track()` with it', () => {
        const only = "lead: $v.osc(10).track({ blend: 'add' })";
        expect(withBlend(only, null)).toBe('lead: $v.osc(10)');
        expect(
            withBlend("lead: $v.osc(10).track({ x: 1, blend: 'add' })", null),
        ).toBe('lead: $v.osc(10).track({ x: 1 })');
        expect(withBlend('lead: $v.osc(10)', null)).toBeNull();
    });

    test.each([
        '{ blend: mode }',
        '{ blend }',
        "{ blend: on ? 'add' : 'screen' }",
        '{ blend: `${mode}` }',
        'look',
    ])('is not written over in .track(%s)', (options) => {
        const source = `const mode = 'add'\nlead: $v.osc(10).track(${options})`;
        expect(withBlend(source, 'screen')).toBeNull();
        expect(withBlend(source, null)).toBeNull();
    });
});

describe('a spread among the options', () => {
    const picture = (options: string) =>
        `const look = { opacity: 0.5, blend: 'add' }\nlead: $v.osc(10).track(${options})`;

    test.each([
        ['{ ...look }', 0.25, '{ ...look, opacity: 0.25 }'],
        ['{ ...look, opacity: 0.25 }', 0.75, '{ ...look, opacity: 0.75 }'],
        // Taken out, the option would leave the one of the spread.
        ['{ ...look, opacity: 0.25 }', null, '{ ...look, opacity: 1 }'],
        ['{ ...look }', null, '{ ...look, opacity: 1 }'],
        // A later spread may hold the opacity that plays.
        ['{ opacity: 0.25, ...look }', 0.75, null],
        ['{ opacity: 0.25, ...look }', null, null],
    ])('%s, set to %s', (options, value, expected) => {
        expect(withLevel(picture(options), 'opacity', value)).toBe(
            expected && picture(expected),
        );
    });

    test('has its blend written over, plain or not', () => {
        const set = picture("{ ...look, blend: 'screen' }");
        expect(withBlend(picture('{ ...look }'), 'screen')).toBe(set);
        expect(withBlend(set, null)).toBe(
            picture("{ ...look, blend: 'normal' }"),
        );
    });
});

test('a picture with a `.track(...)` made elsewhere gains none', () => {
    const source =
        'const p = $v.osc(10).track({ x: 1 })\nlead: p\nother: $v.time';
    expect(withLevel(source, 'x', 0.5, true)).toBeNull();
    expect(withBlend(source, 'add', true)).toBeNull();
});

describe('a control of the other mixer', () => {
    /** Each edit of an option that only a sound has, and only a picture has. */
    const ofSound = (source: string) => [
        ...PROPS.map((prop) => edited(source, prop, 2)),
        ...PROPS.map((prop) => edited(source, prop, null)),
    ];
    const ofPicture = (source: string) => [
        ...VIDEO_LEVELS.map((level) => withLevel(source, level, 0.5)),
        ...VIDEO_LEVELS.map((level) => withLevel(source, level, null)),
        withBlend(source, 'screen'),
        withBlend(source, null),
    ];

    test.each([
        '$v.osc(10)',
        '$v.osc(10).track()',
        '$v.osc(10).track({ opacity: 1 })',
        // What a rewrite from a sound can leave.
        '$v.osc(10).track({ gain: 4, pan: 1, sends: a })',
        'back',
        'shape(5)',
        'other',
        'list[0] as VideoSignal',
        // Stray brackets are read past, and the types before them.
        '$v.osc(10) )',
        'list[0] as VideoSignal )',
    ])('writes no option of a sound on the picture %s', (value) => {
        const source = [
            'const back = $v.osc(10)',
            'const shape = (sides: number) => $v.polygon(sides)',
            'const list = [back]',
            'other: $v.noise()',
            `lead: ${value}`,
        ].join('\n');
        expect(ofSound(source).every((text) => text === null)).toBe(true);
        expect(withLevel(source, 'opacity', 0.5)).not.toBeNull();
    });

    test.each([
        "$saw('c2')",
        "$saw('c2').track()",
        "$saw('c2').track({ gain: 1 })",
        // What a rewrite from a picture can leave.
        "$saw('c2').track({ opacity: 1, x: 0, blend: 'add' })",
        'voice',
        'other',
        '$v.osc(10).toCV()',
        'clip.audio',
        '$bus((mix) => mix)',
        '$group((mix) => mix)',
        "$saw('c2') )",
        // A sound with a picture in it is an error of the code's, not a picture.
        'voice.add($v.osc(10)!) )',
    ])('writes no option of a picture on %s', (value) => {
        const source = [
            "const voice = $saw('c2')",
            "const clip = $v.video('a.mp4')",
            "other: $saw('c2')",
            `lead: ${value}`,
        ].join('\n');
        expect(ofPicture(source).every((text) => text === null)).toBe(true);
        expect(edited(source, 'gain', 2)).not.toBeNull();
    });

    test.each([
        ['unknown', 'unknown'],
        ["on ? $saw('c2') : $v.osc(10)", "(on ? $saw('c2') : $v.osc(10))"],
        ['$v.osc(10).hu', '$v.osc(10).hu'],
        ['half', 'half'],
    ])('writes the options of both on %s, which can be either', (value, on) => {
        const lead = (text: string) => `const half = $\nlead: ${text}`;
        expect(edited(lead(value), 'gain', 2)).toBe(
            lead(`${on}.track({ gain: 2 })`),
        );
        expect(withLevel(lead(value), 'opacity', 0.5)).toBe(
            lead(`${on}.track({ opacity: 0.5 })`),
        );
        expect(withBlend(lead(value), 'add')).toBe(
            lead(`${on}.track({ blend: 'add' })`),
        );
    });
});

test('levels are set on a picture beside and before code that does not parse', () => {
    expect(withLevel('foo(\nlead: $v.osc(10)! )', 'zoom', 2)).toBe(
        'foo(\nlead: ($v.osc(10)!).track({ zoom: 2 }) )',
    );
    expect(
        withBlend("lead: $v.osc(10).track({ blend: 'add' }) ) ]", 'screen'),
    ).toBe("lead: $v.osc(10).track({ blend: 'screen' }) ) ]");
    expect(withLevel('lead: $v.osc(', 'zoom', 2)).toBeNull();
    expect(withBlend('lead: $v.osc(', 'add')).toBeNull();
});
