import { describe, expect, test } from 'vitest';
import { completeAt } from './completionHarness';
import { client, startClient } from './sharedClient';

const TRACKS = `drums: $group((mix) => mix.comp())
sc: $group()
bass: $saw('c2')
verb: $bus()
`;

startClient();

const complete = (patch: string) => completeAt(client, patch);

async function groupsAt(patch: string): Promise<string[]> {
    const { items } = await complete(patch);
    return items
        .filter(({ detail }) => detail === 'Track group')
        .map(({ label }) => label);
}

describe("a track's group", () => {
    test.each([
        'kick$|',
        'kick$d|',
        'kick$d|: $saw(1)',
        'kick$|: $saw(1)',
        '  kick$d|',
        'über$d|:',
        'ﬁne_2$|',
        '_kick$d|: $saw(1)',
        'S__kick$d|: $saw(1)',
        's_kick$d|',
        'kick$d|rums: $saw(1)',
        'kick$2|: $saw(1)',
        'kick$|: $saw(',
        'x: $saw(\nkick$|',
        'if (1) {}\nkick$|',
        'kick$|\nsnare: $saw(1)',
    ])('%s', async (patch) => {
        expect(await groupsAt(TRACKS + patch)).toEqual(['drums', 'sc']);
    });

    test.each([
        ['kick$d|: $saw(1)', 'kick$drums: $saw(1)'],
        ['kick$|: $saw(1)', 'kick$drums: $saw(1)'],
        ['kick$s|c: $saw(1)', 'kick$drums: $saw(1)'],
        ['kick$d|', 'kick$drums'],
    ])('%s becomes %s', async (patch, accepted) => {
        const { accept } = await complete(TRACKS + patch);
        expect(accept('drums')).toBe(TRACKS + accepted);
    });

    test('is never the track itself', async () => {
        const { items } = await complete('a: $group()\nb$a|: $group()');
        expect(
            items
                .filter(({ detail }) => detail === 'Track group')
                .map(({ label, sortText }) => [label, sortText]),
        ).toEqual([['a', '0']]);
    });

    test('is a track whose value is $group()', async () => {
        const patch = `const g = $group()
a: g
b: (g.lpf('c4') as any)!
c: $group()?.comp()
d: (inner := $group()).comp()
e: $saw('c2').amp(g)
f: $mix([g])
g2: $saw(inner)
h: inner.hpf('c3')
i: loop(1)
j: $group((mix) => mix.lpfLadder('c6')._12db)
k: $group((mix) => mix.lpfLadder('c6')._12db.lpf('c3'))
l: $group((mix) => mix.lpfLadder('c6'))?._12db!
m: $saw('c2').lpfLadder('c6')._12db
n: a.level
kick$|`;
        expect(await groupsAt(patch)).toEqual([
            'a',
            'b',
            'c',
            'd',
            'j',
            'k',
            'l',
        ]);
        expect(
            await groupsAt('const $group = () => 1\na: $group()\nk$|'),
        ).toEqual([]);
    });

    test.each([
        'x: $mix(\n  foo$ba|,\n)',
        'x: $mix(\nfoo$ba|,\n)',
        '{\n  foo$d|\n}',
        '/*\nkick$d|\n*/',
        '// kick$d|',
        'x: `\nkick$d|\n`',
        "'kick$d|'",
        '(kick$d|)',
        'kick$d|.lpf()',
        'kick|$drums: $saw(1)',
        '|kick$drums: $saw(1)',
        'kick$drums: $|saw(1)',
        '$d|',
        '_$d|',
        '__kick$d|',
        'for$d|:',
        'a$b: kick$d|',
    ])('%s is not where one goes', async (patch) => {
        expect(await groupsAt(TRACKS + patch)).toEqual([]);
    });

    test.each([
        'pic$|: $v.osc(1)',
        'pic$d|: $v.osc(1)',
        'back: $v.osc(1)\npic$|: back',
    ])('a picture has none: %s', async (patch) => {
        expect(await groupsAt(TRACKS + patch)).toEqual([]);
    });

    test('a label has nothing but groups', async () => {
        const { labels } = await complete(`${TRACKS}kick$d|: $saw(1)`);
        expect(labels).toEqual(['drums', 'sc']);
    });

    test('a word that may be a variable has the rest too', async () => {
        const { labels } = await complete(`${TRACKS}const foo$bar = 3\nfoo$|`);
        expect(labels.slice(0, 2)).toEqual(['drums', 'sc']);
        expect(labels).toContain('foo$bar');
    });

    test('a variable with a $ is offered in a call', async () => {
        const { labels } = await complete(
            `const foo$bar = 3\nx: $mix(\n  foo$ba|,\n)`,
        );
        expect(labels).toContain('foo$bar');
    });
});
