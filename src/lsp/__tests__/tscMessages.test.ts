import { describe, expect, test } from 'vitest';
import { setUpDiagnostics } from './diagnosticsHarness';

const ABOUT_BUSES = 'A bus is a track whose value is $bus().';
const SENDS = `\`sends\` takes a bus track's name, a [name, level] pair, or an array of them. ${ABOUT_BUSES}`;
const SEND_LEVEL = `${SENDS} To set a send's level from a track, wrap the track's name, as in [bus, $c(name)].`;
const BUS_AUDIO =
    "A bus's audio is processed only on its own track, in the function given to its $bus.";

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
        'verb: $bus()\nconst o: TrackOptions = { sends: [[verb, 1], [verb, verb]] }',
        'verb',
        SEND_LEVEL,
    ],
    ['a wrong value of type Send', 'const s: Send = $saw(1)', 's', SENDS],
    [
        'a wrong value of type SendLevel',
        'const s: SendLevel = {}',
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
        'const bus: BusTap = $saw(1)',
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
        "const a: 'x' = 'Send me'",
        'a',
        `Type '"Send me"' is not assignable to type '"x"'.`,
    ],
    [
        "const h = {} as { on(e: 'Send' | 'Stop'): void }\nconst _ = h.on('stop')",
        "'stop'",
        `Argument of type '"stop"' is not assignable to parameter of type '"Send" | "Stop"'.`,
    ],
    [
        'type Send = { go: number }\nconst s: Send = 3',
        's',
        "Type 'number' is not assignable to type 'Send'.",
    ],
    [
        'type SendLevel = 1 | 2\nconst v: SendLevel = 3',
        'v',
        "Type '3' is not assignable to type 'SendLevel'.",
    ],
    [
        'const f = <Send>(): Send => 3\nconst _ = f()',
        '3',
        "Type 'number' is not assignable to type 'Send'.\n  'Send' could be instantiated with an arbitrary type which could be unrelated to 'number'.",
    ],
    [
        'type Signal = { go: 1 }\nverb: $bus()\nconst s: Signal = verb',
        's',
        "Property 'go' is missing in type 'BusTap' but required in type 'Signal'.",
    ],
    [
        'const _ = {\n  class BusTap { go = 1 }\n  const b: BusTap = 3\n  b\n}',
        'b',
        "Type 'number' is not assignable to type 'BusTap'.",
    ],
    [
        'const _ = {\n  class BusTap { go = 1 }\n  new BusTap().nope\n}',
        'nope',
        "Property 'nope' does not exist on type 'BusTap'.",
    ],
    [
        'interface BusTrackOptions { go: 1 }\nconst o: BusTrackOptions = { go: 1, sends: 2 }',
        'sends',
        "Object literal may only specify known properties, and 'sends' does not exist in type 'BusTrackOptions'.",
    ],
    [
        'verb: $bus()\nconst f = (x: { a: number }) => x\nconst _ = f(verb)',
        'verb',
        "Property 'a' is missing in type 'BusTap' but required in type '{ a: number; }'.",
    ],
    [
        'verb: $bus()\n$setTempo(verb)',
        'verb',
        "Argument of type 'BusTap' is not assignable to parameter of type 'number'.",
    ],
    [
        'verb: $bus()\nconst _ = $sampler(verb, 1)',
        'verb',
        "Argument of type 'BusTap' is not assignable to parameter of type 'string'.",
    ],
    [
        "verb: $bus()\nconst m = new Map<string, number>()\nconst _ = m.set('a', verb)",
        'verb',
        "Argument of type 'BusTap' is not assignable to parameter of type 'number'.",
    ],
    [
        'const h = {} as { mix(o: { sends: string }): void }\nverb: $bus()\nconst _ = h.mix({ sends: verb })',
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
    expect(
        await errorsIn(`kick: $saw(1)\nconst _ = {\n${statement}\n}`),
    ).toEqual([[2588, 'kick', "Cannot assign to track 'kick'."]]);
});

describe('tracks that read each other', () => {
    test.each([
        'const voice = (x) => $saw(1).amp(x)\na: voice(b)\nb: voice(a)',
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
        ['const v = { let b = $bus(); b }\nverb: v', 'v', 'bus'],
        ['verb: true ? $bus() : $saw(1)', 'true ? $bus() : $saw(1)', 'bus'],
        [
            'const id = <T,>(x: T) => x\ndrums: id($group())',
            'id($group())',
            'group',
        ],
    ])('is an error: %j', async (patch, text, kind) => {
        expect(await errorsIn(patch)).toEqual([[2345, text, UNSEEN(kind)]]);
    });

    test.each([
        'const v = $bus()\nverb: v',
        'const v = $bus()\nverb: v.track({ gain: 1 })',
        'const mk = () => $group()\ndrums: mk()',
    ])('is a bus or group where it always is one: %j', async (patch) => {
        expect(await errorsIn(patch)).toEqual([]);
    });
});
