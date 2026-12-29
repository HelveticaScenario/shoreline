/** What the editor offers and says of groups of pictures. */
import { describe, expect, test } from 'vitest';
import type {
    Hover,
    LocationLink,
    MarkupContent,
} from 'vscode-languageserver-protocol';
import { unwrittenKindMessage } from '@shoreline/lang';
import { completeAt } from './completionHarness';
import { textAt } from './cursorText';
import { setUpDiagnostics } from './diagnosticsHarness';
import { ask, renames } from './renameHarness';
import { runError } from './runError';
import { client } from './sharedClient';

const { errorsIn } = setUpDiagnostics();

describe('errors', () => {
    test.each([
        'dot$shapes: $v.shape(0.1)\nshapes: $v.group()\necho: shapes.hue(0.3).add(dot)',
        'dot$shapes: $v.shape(0.1)\nshapes$1: $v.group((mix) => $v.src(1).layer(mix))\nshow: $v.src(1)',
        'inner$outer: $v.group((m) => m.blur())\nouter: $v.group().track({ blend: "add" })',
        'const mk = () => $v.group((mix) => mix.bloom())\nshapes: mk()',
        'x: true ? $v.group() : $v.osc(5)\ndot$x: $v.shape(0.1)',
    ])('has none: %s', async (patch) => {
        expect(await errorsIn(patch)).toEqual([]);
    });

    const inPictures = (label: string) =>
        `\`${label}\`: shapes is a group of pictures, from $v.group(). Only a picture can play into it: a sound plays into a $group()`;
    const IN_BUS = 'verb is a bus, and a bus cannot play into a group';

    test.each([
        ['kick$shapes: $saw(1)', 'SL1002', inPictures('kick$shapes')],
        [
            'const kit = [$saw(1)]\nkick$shapes: kit[0]',
            'SL2004',
            inPictures('kick$shapes'),
        ],
        [
            'const kit = { hat: $sine(1).range(0, 1) }\nhat$shapes: kit.hat',
            'SL2004',
            inPictures('hat$shapes'),
        ],
        ['verb$shapes: $bus()', 'SL2003', IN_BUS],
    ])('has one on the group of %j', async (track, code, message) => {
        const patch = `shapes: $v.group()\n${track}`;
        expect(await errorsIn(patch)).toEqual([[code, 'shapes', message]]);
        expect(runError(patch)?.replace(/^track /, '')).toBe(message);
    });

    // Whether a track is a picture, or a group, has to show where it is written.
    test.each([
        ['let g = $v.group()\nx: g\ndot$x: $v.osc(1)\nkick$x: $saw(1)', ['g']],
        [
            'const o = { g: $v.group(), dot: $v.osc(1) }\nx: o.g\ndot$x: o.dot',
            ['o.g', 'o.dot'],
        ],
        [
            'const all = [$v.osc(1), $v.group()]\nx: all[1]\nkick$x: $saw(1)',
            ['all[1]'],
        ],
        ['const all = [$v.osc(1)]\nx: $saw(1)\ndot$x: all[0]', ['all[0]']],
        [
            'const o = { opacity: 0.5 }\nlet g = $v.group()\nx: g.track(o)',
            ['g.track(o)'],
        ],
    ])('has only that a picture does not show: %s', async (patch, values) => {
        const message = unwrittenKindMessage('video');
        expect(await errorsIn(patch)).toEqual(
            values.map((value) => [2345, value, message]),
        );
        expect(runError(patch)).toBe(message);
    });

    test.each([
        [
            'mult',
            2551,
            'let p = trail.mult(0.95)\np = p.add($v.shape(0.1))\ntrail: p',
        ],
        [
            'scale',
            2339,
            'let p = trail.scale(1.02)\np = p.add($v.shape(0.1))\ntrail: p',
        ],
    ])(
        'has it where a track that builds on itself hides that it is one: %s',
        async (method, code, patch) => {
            expect(await errorsIn(patch)).toEqual([
                [code, method, unwrittenKindMessage('video', 'trail')],
            ]);
        },
    );

    test.each([
        ['$saw(1).add(a)', 'hue'],
        ['sounds[0]', 'color'],
        ['kit.lead', 'scale'],
        ['held', 'repeat'],
        ['a.amp(0.5)', 'kaleid'],
    ])('has none for what the sound %s lacks', async (value, method) => {
        const sounds = `const sounds = [$saw(1)]
const kit = { lead: $\`c e g\` }
let held = $saw(1)`;
        expect(
            await errorsIn(`${sounds}\na: ${value}\nb: a.${method}(2)`),
        ).toEqual([
            [
                2339,
                method,
                `Property '${method}' does not exist on type 'TrackTap'.`,
            ],
        ]);
    });

    test('has none for a sound made from one that the checker knows nothing of', async () => {
        const patch = `const pick = (xs, i) => xs[i]
lead: pick([$saw(1), $sine(2)], 0)
fat: lead.add($saw(2))`;
        expect(await errorsIn(`${patch}\nx: fat.scale(2)`)).toEqual([
            [
                2339,
                'scale',
                "Property 'scale' does not exist on type 'TrackTap'.",
            ],
        ]);
        const [[, at, message]] = await errorsIn(`${patch}\nkick$fat: $saw(1)`);
        expect(at).toBe('fat');
        expect(message).toContain('fat is not a group');
    });

    test.each(['[$v.osc(1)][0]', 'true ? $v.osc(10) : $saw(1)'])(
        'has it on the methods of the picture %s, which its line hides',
        async (value) => {
            const untold = unwrittenKindMessage('video');
            expect(await errorsIn(`a: ${value}\nb: a.kaleid(2)`)).toEqual([
                [2345, value, untold],
                [2339, 'kaleid', unwrittenKindMessage('video', 'a')],
            ]);
        },
    );

    test.each([
        ['p'],
        ['[p][0]'],
        ['shapes.p'],
        ['held'],
        ['mk()'],
        ['p.add(1)'],
        ['true ? $saw(1) : p'],
    ])('has it through a track with the value %s', async (value) => {
        const untold = '[$v.osc(1)][0]';
        const patch = `const shapes = { p }
let held = p
function mk() { return p }
p: ${untold}
a: ${value}
b: a
c: b.kaleid(2)`;
        expect(await errorsIn(patch)).toEqual([
            [2345, untold, unwrittenKindMessage('video')],
            [2339, 'kaleid', unwrittenKindMessage('video', 'b')],
        ]);
    });

    test('has none on the group of a track made from a picture that its line hides', async () => {
        const patch = `shapes: $v.group()
p: [$v.osc(1)][0]
a$shapes: p.add(1)`;
        expect(await errorsIn(patch)).toEqual([
            [2345, '[$v.osc(1)][0]', unwrittenKindMessage('video')],
        ]);
    });

    test.each([
        ['mix.lead'],
        ['sounds[0].amp(p)'],
        ['sounds[0].amp(told.toCV())'],
        ['p.toCV()'],
    ])('has none for the sound %s beside a picture', async (value) => {
        const patch = `const sounds = [$saw(1)]
const mix = { lead: sounds[0], p, told }
told: $v.osc(1)
p: [$v.osc(1)][0]
a: ${value}
b: a.kaleid(2)`;
        expect((await errorsIn(patch)).at(-1)).toEqual([
            2339,
            'kaleid',
            "Property 'kaleid' does not exist on type 'TrackTap'.",
        ]);
    });

    test.each([
        ['tr', 'shapes: $v.group().tr'],
        ['hue', 'shapes: $v.group().hue(0.2)'],
    ])(
        'has one for %s, not on the tracks in the group: %s',
        async (member, group) => {
            expect(
                await errorsIn(
                    `dot$shapes: $v.shape(0.1)\nring$shapes: $v.osc(1)\n${group}`,
                ),
            ).toEqual([
                [
                    2339,
                    member,
                    `Property '${member}' does not exist on type 'VideoGroup'.`,
                ],
            ]);
        },
    );

    test.each([
        ['$v.group(5)', '5'],
        ['$v.group({})', '{}'],
        ['$v.group($v.osc(1))', '$v.osc(1)'],
        ['$v.group((mix) => 1)', '1'],
        ['$v.group((mix) => { mix.blur() })', '(mix) => { mix.blur() }'],
        ['$v.group((mix) => $v.group())', '$v.group()'],
    ])('says what the run says of %s', async (group, at) => {
        const patch = `shapes: ${group}`;
        const said = runError(patch);
        expect(said).not.toBeNull();
        const errors = await errorsIn(patch);
        expect(errors.map(([, text, message]) => [text, message])).toEqual([
            [at, said],
        ]);
    });
});

describe('completion', () => {
    const TRACKS = `drums: $group()
shapes$1: $v.group((mix) => mix.bloom())
dot$shapes: $v.shape(0.1)
back: $v.osc(1)
`;
    const GROUPS = ['Picture group', 'Track group'];

    async function groupsAt(patch: string) {
        const { items } = await completeAt(client, TRACKS + patch);
        return items
            .filter(({ detail }) => GROUPS.includes(detail ?? ''))
            .map(({ detail, label }) => [label, detail]);
    }

    test.each([
        ['ring$|: $v.osc(1)', [['shapes', 'Picture group']]],
        ['ring$s|: back', [['shapes', 'Picture group']]],
        ['kick$|: $saw(1)', [['drums', 'Track group']]],
        [
            'ring$|',
            [
                ['drums', 'Track group'],
                ['shapes', 'Picture group'],
            ],
        ],
    ])('offers the groups for %j', async (patch, expected) => {
        expect(await groupsAt(patch)).toEqual(expected);
    });

    test('offers a picture the numbers first', async () => {
        const { accept, items } = await completeAt(
            client,
            `${TRACKS}ring$|: $v.osc(1)`,
        );
        const inOrder = items.toSorted((a, b) =>
            a.sortText! < b.sortText! ? -1 : 1,
        );
        expect(inOrder.at(0)?.label).toBe('1');
        expect(inOrder.at(-1)?.label).toBe('shapes');
        expect(accept('shapes')).toBe(`${TRACKS}ring$shapes: $v.osc(1)`);
    });

    test('never offers a track itself', async () => {
        const { labels } = await completeAt(client, 'a$|: $v.group()');
        expect(labels).not.toContain('a');
    });

    test('offers $v.src the picture that a group plays into, not its tracks', async () => {
        const { items } = await completeAt(
            client,
            'dot$shapes: $v.shape(0.1)\nshapes$1: $v.group()\nshow$2: $v.src(|)',
        );
        expect(items.map(({ detail, label }) => [label, detail])).toEqual([
            ['1', 'Picture: shapes'],
            ['2', 'Picture: show'],
        ]);
    });
});

test('hover on the group of a label shows its name', async () => {
    const { answer } = await ask<Hover>(
        'hover',
        'dot$sha|pes: $v.shape(0.1)\nshapes: $v.group()',
    );
    expect((answer.contents as MarkupContent).value).toContain(
        'shapes: VideoTrackTap',
    );
});

test('the group of a label leads to its track', async () => {
    const { answer, text } = await ask<LocationLink[]>(
        'definition',
        'dot$sha|pes: $v.shape(0.1)\nshapes: $v.group()',
    );
    expect(
        answer.map(({ targetSelectionRange: name }) => [
            name.start.line,
            textAt(text, name),
        ]),
    ).toEqual([[1, 'shapes']]);
});

const GROUPED = (name: string) =>
    `dot$${name}: $v.shape(0.1)\n${name}: $v.group()\necho: ${name}.hue(0.3)`;

renames('a group of pictures', [
    [
        'from the label of a track in it',
        GROUPED('shapes').replace('$shapes', '$sha|pes'),
        'forms',
        GROUPED('forms'),
    ],
    [
        'from its own label',
        GROUPED('shapes').replace('\nshapes', '\nsha|pes'),
        'forms',
        GROUPED('forms'),
    ],
    [
        'from a use',
        GROUPED('shapes').replace('shapes.hue', 'sha|pes.hue'),
        'forms',
        GROUPED('forms'),
    ],
]);
