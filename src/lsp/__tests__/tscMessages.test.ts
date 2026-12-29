import { describe, expect, test } from 'vitest';
import { setUpDiagnostics } from './diagnosticsHarness';

const ABOUT_BUSES = 'A bus is a track whose value is $bus().';
const SENDS = `\`sends\` takes a bus track's name, a [name, level] pair, or an array of them. ${ABOUT_BUSES}`;
const SEND_LEVEL = `${SENDS} To set a send's level from a track, wrap the track's name, as in [bus, $c(name)].`;
const BUS_AUDIO =
    "A bus's audio is processed only on its own track, in the function given to its $bus.";

const PICTURE_TAKES = 'opacity, blend, x, y, zoom, hue and saturation';
const SOUND_TAKES = 'gain, pan, spread and sends';
const forPicture = (option: string) =>
    `\`${option}\` is for the .track of a picture, and this is a sound. The .track of a sound takes ${SOUND_TAKES}`;
const OPACITY_IS_ONE_VALUE =
    '`opacity` is one value for the whole picture, so it takes a number or an audio signal. To shape a picture with another, chain .mask(...), as in $v.osc(10).mask($v.shape())';
const MAIN_OPACITY =
    '$v.setMainOpacity: `opacity` must be a finite number or an audio signal';

const { diagnosticsFor, errorsIn } = setUpDiagnostics();

test.each<[name: string, patch: string, text: string, message: string]>([
    [
        'a track sent to another',
        'a: $saw(1)\nlead: $sine(2).track({ sends: a })',
        'a',
        SENDS,
    ],
    [
        'a track sent to another at a level',
        'a: $saw(1)\nlead: $sine(2).track({ sends: [a, 2] })',
        'a',
        SENDS,
    ],
    [
        'a wrong send after a right one',
        'a: $saw(1)\nverb: $bus()\nlead: $sine(2).track({ sends: [[verb, 2], [a, 1]] })',
        'a',
        SENDS,
    ],
    [
        'a send to a group',
        'g: $group()\nlead: $saw(1).track({ sends: g })',
        'g',
        SENDS,
    ],
    [
        'a send to a signal',
        'lead: $sine(2).track({ sends: [$saw(1), 2] })',
        '$saw(1)',
        SENDS,
    ],
    [
        'a send to a bus with no track',
        'lead: $sine(2).track({ sends: $bus() })',
        '$bus()',
        SENDS,
    ],
    [
        'options with a wrong send',
        'const o = { sends: $saw(1) }\nlead: $sine(2).track(o)',
        'o',
        SENDS,
    ],
    [
        'a track as the level of a send',
        'a: $saw(1)\nverb: $bus()\nlead: $sine(2).track({ sends: [verb, a] })',
        'a',
        SEND_LEVEL,
    ],
    [
        'a bus as the level of a send',
        'verb: $bus()\nroom: $bus()\nlead: $sine(2).track({ sends: [[verb, room]] })',
        'room',
        SEND_LEVEL,
    ],
    [
        'a bus as the level of a later send',
        'verb: $bus()\nlead: $sine(1).track({ sends: [[verb, 1], [verb, verb]] })',
        'verb',
        SEND_LEVEL,
    ],
    [
        'a constant that holds a group as a send',
        'g: $group()\nverb: $bus()\nconst n = g\nlead: $sine(1).track({ sends: [[verb, 1], [n, 1]] })',
        'n',
        SENDS,
    ],
    [
        'a signal as a send after a constant that holds a bus',
        'verb: $bus()\nconst v = verb\nlead: $sine(1).track({ sends: [[v, 2], [$saw(1), 2]] })',
        '$saw(1)',
        SENDS,
    ],
    [
        'a send whose value is not known, after a right one',
        'verb: $bus()\nconst f = () => $saw(1)\nlead: $sine(1).track({ sends: [[verb, 1], [f(), 1]] })',
        '[[verb, 1], [f(), 1]]',
        SENDS,
    ],
    [
        'a send of one part',
        'verb: $bus()\nlead: $sine(1).track({ sends: [[verb, 1], [verb]] })',
        '[verb]',
        SENDS,
    ],
    [
        'a number in a list of sends',
        'verb: $bus()\nlead: $sine(1).track({ sends: [verb, verb, 3] })',
        '3',
        SENDS,
    ],
    [
        'a wrong send in parentheses',
        'a: $saw(1)\nlead: $sine(1).track({ sends: [[(a), 1]] })',
        'a',
        SENDS,
    ],
    [
        'a wrong send in a shorthand property',
        'a: $saw(1)\nconst sends = a\nlead: $sine(1).track({ sends })',
        'sends',
        SENDS,
    ],
    [
        'a wrong send in typed options',
        'verb: $bus()\nconst o: TrackOptions = { sends: [[verb, 1], [verb, verb]] }\no',
        'verb',
        SEND_LEVEL,
    ],
    ['a wrong value of type Send', 'const s: Send = $saw(1)\ns', 's', SENDS],
    [
        'a wrong value of type SendLevel',
        'const s: SendLevel = {}\ns',
        's',
        SEND_LEVEL,
    ],
    [
        'a text that is no level, after a right send',
        "verb: $bus()\nlead: $sine(1).track({ sends: [[verb, 1], [verb, 'x']] })",
        "'x'",
        `Type '"x"' is not assignable to type 'Signal'.`,
    ],
    [
        'a bus in a list of signals',
        'verb: $bus()\nlead: $mix([verb, $saw(1)])',
        'verb',
        `A bus track's name is not a signal. ${BUS_AUDIO}`,
    ],
    [
        'a bus as a signal that is joined',
        'verb: $bus()\nlead: $saw(1).concat(verb)',
        'verb',
        `A bus track's name is not a signal. ${BUS_AUDIO}`,
    ],
    [
        'a send of a bus',
        'verb: $bus()\nroom: $bus().track({ sends: verb })',
        'sends',
        'A bus cannot send to another bus.',
    ],
    [
        'an option of a sound on a picture',
        'pic: $v.osc(1).track({ gain: 3 })',
        'gain',
        `\`gain\` is for the .track of a sound, and this is a picture. The .track of a picture takes ${PICTURE_TAKES}`,
    ],
    [
        'an option of a picture on a sound',
        'lead: $saw(1).track({ opacity: 1 })',
        'opacity',
        forPicture('opacity'),
    ],
    [
        'an option of a picture on a group',
        'drums: $group().track({ zoom: 1 })',
        'zoom',
        forPicture('zoom'),
    ],
    [
        'an option of a picture on a bus',
        'verb: $bus().track({ blend: "add" })',
        'blend',
        forPicture('blend'),
    ],
    [
        'an option that no track has, on a sound',
        'lead: $saw(1).track({ level: 1 })',
        'level',
        `.track has no \`level\` option: it takes ${SOUND_TAKES}, and the track's label sets its name, mute, solo and channels`,
    ],
    [
        'an option that no track has, on a picture',
        'pic: $v.osc(1).track({ mute: true })',
        'mute',
        `.track has no \`mute\` option: it takes ${PICTURE_TAKES}, and the track's label sets its name, mute and solo`,
    ],
    [
        'a picture as a level of a picture',
        'back: $v.osc(1)\npic: $v.osc(1).track({ opacity: back })',
        'opacity',
        OPACITY_IS_ONE_VALUE,
    ],
    [
        'options with a picture as a level',
        'const o = { opacity: $v.shape() }\npic: $v.osc(1).track(o)',
        'o',
        OPACITY_IS_ONE_VALUE,
    ],
    [
        'a picture as the main opacity',
        'back: $v.osc(1)\n$v.setMainOpacity(back)',
        'back',
        OPACITY_IS_ONE_VALUE,
    ],
    [
        'a text as the main opacity',
        "back: $v.osc(1)\n$v.setMainOpacity('x')",
        "'x'",
        MAIN_OPACITY,
    ],
    [
        'a list as the main opacity',
        'back: $v.osc(1)\n$v.setMainOpacity([1, 0])',
        '[1, 0]',
        MAIN_OPACITY,
    ],
    [
        'options as the main opacity',
        'back: $v.osc(1)\n$v.setMainOpacity({ opacity: 1 })',
        '{ opacity: 1 }',
        MAIN_OPACITY,
    ],
    [
        'a bus as a signal',
        'verb: $bus()\nlead: $saw(verb)',
        'verb',
        `A bus track's name is not a signal. ${BUS_AUDIO}`,
    ],
    [
        'a bus as a signal of one of several signatures',
        'verb: $bus()\nlead: $saw(1).amp(verb)',
        'verb',
        `A bus track's name is not a signal. ${BUS_AUDIO}`,
    ],
    [
        'a bus as a signal inside a send',
        'verb: $bus()\nlead: $sine(1).track({ sends: [verb, $saw(verb)] })',
        'verb',
        `A bus track's name is not a signal. ${BUS_AUDIO}`,
    ],
    [
        'an effect on the name of a bus',
        "verb: $bus()\nlead: verb.lpf('c4')",
        'lpf',
        `Property 'lpf' does not exist on a bus track. ${BUS_AUDIO}`,
    ],
    [
        'a signal as a bus',
        'const bus: BusTap = $saw(1)\nbus',
        'bus',
        `This is not a bus. ${ABOUT_BUSES}`,
    ],
])(
    '%s is told in the words of the mixer',
    async (_name, patch, text, message) => {
        expect((await errorsIn(patch)).map(([, ...error]) => error)).toEqual([
            [text, message],
        ]);
    },
);

test.each<[patch: string, errors: [text: string, message: string][]]>([
    [
        'a: $saw(1)\nb: $saw(2)\nverb: $bus()\nlead: $sine(2).track({ sends: [verb, a, b] })',
        [
            ['a', SENDS],
            ['b', SENDS],
        ],
    ],
    [
        'a: $saw(1)\nb: $saw(2)\nverb: $bus()\nlead: $sine(2).track({ sends: [[a, 1], [b, 2]] })',
        [
            ['a', SENDS],
            ['b', SENDS],
        ],
    ],
    [
        'a: $saw(1)\nverb: $bus()\nlead: $sine(2).track({ sends: [[a, 1], [verb, verb]] })',
        [
            ['a', SENDS],
            ['verb', SEND_LEVEL],
        ],
    ],
    [
        'a: $saw(1)\nb: $saw(2)\nlead: $sine(2).track({ sends: [a, b] })',
        [
            ['a', SENDS],
            ['b', SEND_LEVEL],
        ],
    ],
])('every wrong send in %j is told at once', async (patch, errors) => {
    expect((await errorsIn(patch)).map(([, ...error]) => error)).toEqual(
        errors,
    );
});

test('the level of a later send is on the level, not on the bus', async () => {
    const [error] = await diagnosticsFor(
        'verb: $bus()\nlead: $sine(1).track({ sends: [[verb, 1], [verb, verb]] })',
    );
    expect(error.range.start).toEqual({ character: 49, line: 1 });
});

test.each<[patch: string, text: string, message: string]>([
    [
        "const a: 'x' = 'Send me'\na",
        'a',
        `Type '"Send me"' is not assignable to type '"x"'.`,
    ],
    [
        "declare const h: { on(e: 'Send' | 'Stop'): void }\nh.on('stop')",
        "'stop'",
        `Argument of type '"stop"' is not assignable to parameter of type '"Send" | "Stop"'.`,
    ],
    [
        'type Send = { go: number }\nconst s: Send = 3\ns',
        's',
        "Type 'number' is not assignable to type 'Send'.",
    ],
    [
        'type SendLevel = 1 | 2\nconst v: SendLevel = 3\nv',
        'v',
        "Type '3' is not assignable to type 'SendLevel'.",
    ],
    [
        'const f = <Send>(): Send => 3\nf()',
        '3',
        "Type 'number' is not assignable to type 'Send'.\n  'Send' could be instantiated with an arbitrary type which could be unrelated to 'number'.",
    ],
    [
        'type Signal = { go: 1 }\nverb: $bus()\nconst s: Signal = verb\ns',
        's',
        "Property 'go' is missing in type 'BusTap' but required in type 'Signal'.",
    ],
    [
        'class BusTap { go = 1 }\nconst b: BusTap = 3\nb',
        'b',
        "Type 'number' is not assignable to type 'BusTap'.",
    ],
    [
        'class BusTap { go = 1 }\nnew BusTap().nope',
        'nope',
        "Property 'nope' does not exist on type 'BusTap'.",
    ],
    [
        'interface BusTrackOptions { go: 1 }\nconst o: BusTrackOptions = { go: 1, sends: 2 }\no',
        'sends',
        "Object literal may only specify known properties, and 'sends' does not exist in type 'BusTrackOptions'.",
    ],
    [
        'interface TrackOptions { go: 1 }\nconst o: TrackOptions = { go: 1, zoom: 2 }\no',
        'zoom',
        "Object literal may only specify known properties, and 'zoom' does not exist in type 'TrackOptions'.",
    ],
    [
        'type VideoLevel = 1\nconst opacity: VideoLevel = $v.osc(1)\nopacity',
        'opacity',
        "Type 'VideoSignal' is not assignable to type '1'.",
    ],
    [
        'verb: $bus()\nconst f = (x: { a: number }) => x\nf(verb)',
        'verb',
        "Property 'a' is missing in type 'BusTap' but required in type '{ a: number; }'.",
    ],
    [
        'verb: $bus()\n$setTempo(verb)',
        'verb',
        "Argument of type 'BusTap' is not assignable to parameter of type 'number'.",
    ],
    [
        'verb: $bus()\n$sampler(verb, 1)',
        'verb',
        "Argument of type 'BusTap' is not assignable to parameter of type 'string'.",
    ],
    [
        "verb: $bus()\nconst m = new Map<string, number>()\nm.set('a', verb)",
        'verb',
        "Argument of type 'BusTap' is not assignable to parameter of type 'number'.",
    ],
    [
        'declare const h: { mix(o: { sends: string }): void }\nverb: $bus()\nh.mix({ sends: verb })',
        'sends',
        "Type 'BusTap' is not assignable to type 'string'.",
    ],
    ['kick: $saw(__sleepy)', '__sleepy', "Cannot find name '__sleepy'."],
])(
    "%j keeps tsc's words, which are about something else",
    async (patch, text, message) => {
        expect((await errorsIn(patch)).map(([, ...error]) => error)).toEqual([
            [text, message],
        ]);
    },
);

test.each([
    '({ kick } = { kick: 1 })',
    '({ kick = 2 } = {} as { kick?: any })',
    '({ kick: kick } = { kick: 1 })',
    '[kick] = [1]',
    '[{ kick }] = [{ kick: 1 }]',
    'for ({ kick } of [{ kick: 1 }]) {}',
    'kick++',
])('%j assigns to the track', async (statement) => {
    expect(await errorsIn(`kick: $saw(1)\n;${statement}`)).toEqual([
        [2588, 'kick', "Cannot assign to track 'kick'."],
    ]);
});

describe('tracks that read each other', () => {
    test.each([
        'function voice(x) { return $saw(1).amp(x) }\na: voice(b)\nb: voice(a)',
        'a: [b][0]\nb: [a][0]',
        'verb: $bus((mix) => mix.amp(lead))\nlead: $saw(1).amp(verb.level).track({ sends: verb })',
    ])('are no error: %j', async (patch) => {
        expect(await errorsIn(patch)).toEqual([]);
    });
});

describe('a bus or group the patch cannot see', () => {
    const UNSEEN = (kind: string) =>
        `This track's value can be a ${kind}, but the patch can't tell from how it is written. Give the track $${kind}(…) itself, or a const or function that always gives one.`;

    test.each([
        ['let v = $bus()\nverb: v', 'v', 'bus'],
        ['verb: true ? $bus() : $saw(1)', 'true ? $bus() : $saw(1)', 'bus'],
        ['const box = { g: $group() }\ndrums: box.g', 'box.g', 'group'],
    ])('is an error: %j', async (patch, text, kind) => {
        expect(await errorsIn(patch)).toEqual([[2345, text, UNSEEN(kind)]]);
    });

    test.each([
        'const v = $bus()\nverb: v',
        'const v = $bus()\nverb: v.track({ gain: 1 })',
        'function mk() { return $group() }\ndrums: mk()',
        'const id = <T,>(x: T) => x\ndrums: id($group())',
    ])('is a bus or group where it always is one: %j', async (patch) => {
        expect(await errorsIn(patch)).toEqual([]);
    });
});

describe('a picture the patch cannot see', () => {
    const UNSEEN =
        "This track's value can be a picture, but the patch can't tell from how it is written. Give the track the picture or $v.group(…) itself, or a const or function that always gives one. If it is always a picture, write `as VideoSignal` after it.";

    test.each([
        ['let v = $v.osc(10)\npic: v', 'v'],
        ["let v = $v.video('/a.mp4')\npic: v", 'v'],
        ['pic: true ? $v.osc(10) : $saw(1)', 'true ? $v.osc(10) : $saw(1)'],
        ['back: $v.osc(10)\nlet v = back\npic: v', 'v'],
    ])('is an error: %j', async (patch, text) => {
        expect(await errorsIn(patch)).toEqual([[2345, text, UNSEEN]]);
    });

    test.each([
        'pic: $v.osc(10)',
        "clip: $v.video('/a.mp4')\nsoundtrack: $v.video('/a.mp4').audio",
        'let v = $v.osc(10)\npic: v as VideoSignal',
        'const layers = [1, 2].map((n) => $v.osc(n)).reduce((a, b) => a.add(b))\npic: layers as VideoSignal',
        'const f = (s) => s.hue(0.1)\npic: f($v.osc(10))',
        'pic: back.hue(0.1)\nback: $v.osc(10)',
        'pic: pic.add($v.osc(10))',
    ])('is a picture where it always is one: %j', async (patch) => {
        expect(await errorsIn(patch)).toEqual([]);
    });
});

describe('a picture given to a sound', () => {
    test.each([
        "back: $v.osc(1)\nbass$2: $saw('c2').add(back)",
        'back: $v.osc(1)\nkick: $saw(1)\nbass$2m: kick.add(back)',
        'back: $v.osc(1)\nconst d = $saw(1)\nk: $group()\nz$k: d.add(back)',
        "back: $v.osc(1)\nbass: $saw('c2').add(back)\nlead: $saw(1).amp(bass)",
    ])('is the one error: %j', async (patch) => {
        const errors = await errorsIn(patch);
        expect(errors.map(([, text]) => text)).toEqual(['back']);
    });

    const NO_SOUND =
        'A picture is not a signal for sound. To follow its brightness, read it with .toCV(), as in $v.osc(10).toCV()';

    test.each([
        ['bass: [$saw(1), back]', 'back'],
        ['bass: [back]', 'back'],
        ['bass: [[$saw(1), back], 1]', 'back'],
        ['const all = [$saw(1), back] as const\nbass: all', 'all'],
        ['const all = [$saw(1), back]\nbass: all', 'all'],
        ['const all = [[$saw(1), [back]], 1]\nbass: all', 'all'],
        ['const all = [[$saw(1), [back]], 1] as const\nbass: all', 'all'],
    ])('is an error in the list of a track: %j', async (patch, text) => {
        expect(await errorsIn(`back: $v.osc(1)\n${patch}`)).toEqual([
            [expect.any(Number), text, NO_SOUND],
        ]);
    });

    test.each([
        "bass: [$saw(1), 'c2', 3, [$sine(1)]]",
        'const all = [1, back.toCV()] as const\nbass: all',
        'const any = [JSON.parse(`1`)]\nbass: any',
        'bass: [1, 2].map((n) => $saw(n))',
    ])('leaves a list of sounds alone: %j', async (patch) => {
        expect(await errorsIn(`back: $v.osc(1)\n${patch}`)).toEqual([]);
    });
});

test.each(['audio', '_playhead'])(
    "a picture track's name has no `%s`",
    async (member) => {
        expect(
            await errorsIn(
                `back: $v.video('/a.mp4')\nsoundtrack: back.${member}`,
            ),
        ).toEqual([
            [
                2339,
                member,
                `The name of a picture's track has no \`${member}\`. Put the video file in a const, label the const to show it, and read \`${member}\` from the const.`,
            ],
        ]);
        expect(
            await errorsIn(
                `const clip = $v.video('/a.mp4')\nback: clip\nsoundtrack: clip.${member}`,
            ),
        ).toEqual([]);
    },
);

describe('a track written as a picture whose value is not one', () => {
    test('is an error', async () => {
        expect(
            await errorsIn(
                "const kit = Object.fromEntries([['hue', () => $saw(1)]])\npic: kit.hue()",
            ),
        ).toEqual([
            [
                2345,
                'kit.hue()',
                'This track is written as a picture, but its value is not one. Give the track one picture, such as $v.osc(10), or a sound.',
            ],
        ]);
    });

    test.each([
        ['pic: $saw(1).add($v.osc(1))', '$v.osc(1)'],
        ['pic: $saw(1).hue(0.1)', 'hue'],
        ['pic: $v.oscc(1)', 'oscc'],
        ['pic: $v.osc(1).huee(1)', 'huee'],
    ])('has only the error inside it: %j', async (patch, text) => {
        expect((await errorsIn(patch)).map(([, at]) => at)).toEqual([text]);
    });
});

test.each([
    'const mk = () => ({ hue: () => $saw(1) })\nx: mk().hue()',
    'const kit = { drums: { blend: (n: number) => $saw(n) } }\nx: kit.drums.blend(1)',
    'let kit = { add: (p: VideoSignal) => $saw(p.toCV()) }\nx: kit.add($v.osc(1))',
])(
    "a sound from the patch's own method with a picture's name is no error: %j",
    async (patch) => {
        expect(await errorsIn(patch)).toEqual([]);
    },
);

test.each([
    ['pic', SENDS],
    ['[pic, 1]', SENDS],
    ['[[verb, 1], pic]', SENDS],
    ['[verb, pic]', SEND_LEVEL],
])(
    'a picture in a send is an error on the picture: %s',
    async (sends, message) => {
        const errors = await errorsIn(
            `pic: $v.osc(10)\nverb: $bus()\nlead: $saw(1).track({ sends: ${sends} })`,
        );
        expect(errors).toEqual([[expect.any(Number), 'pic', message]]);
    },
);
