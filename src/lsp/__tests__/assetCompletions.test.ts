import { beforeAll, describe, expect, test } from 'vitest';
import {
    BUILTIN_DRAWINGS,
    BUILTIN_WAV_PATHS,
} from '../../shared/builtinAssets';
import { BUILTIN_DX7_VOICES } from '../../shared/builtinDx7';
import type { WorkspaceAssetEntry } from '../protocol';
import { completeAt, typed } from './completionHarness';
import { createLspTestClient } from './lspTestHarness';
import { client, startClient } from './sharedClient';

const WAVS = ['/wavs/kick.wav', "/wavs/don't.wav", '/wavs/pads/warm.wav'];

const ASSETS: WorkspaceAssetEntry[] = [
    ...WAVS.map((path) => ({ kind: 'wav' as const, path })),
    { kind: 'image', path: '/pictures/photo.png' },
    { kind: 'video', path: '/clips/loop.mp4' },
    {
        kind: 'syx',
        path: '/dx7/rom1a.syx',
        voices: ['E.PIANO 1', 'BASS    3', 'E.PIANO 1'],
    },
    { kind: 'syx', path: '/dx7/lone.syx', voices: ['BRASS 1'] },
    { kind: 'syx', path: '/dx7/broken.syx' },
];

const SYX = [
    '/dx7/rom1a.syx',
    '/dx7/rom1a.syx#E.PIANO 1',
    '/dx7/rom1a.syx#BASS    3',
    '/dx7/rom1a.syx#@2',
    '/dx7/lone.syx',
    '/dx7/broken.syx',
];

const EVERY_PATH = [...WAVS, '/pictures/photo.png', '/clips/loop.mp4', ...SYX];

const BUILTIN_WAVS = BUILTIN_WAV_PATHS;
const BUILTIN_SVGS = BUILTIN_DRAWINGS.map(({ path }) => path);
const BUILTIN_VOICES = BUILTIN_DX7_VOICES.map(({ path }) => path);

startClient();

beforeAll(() => {
    client.server.updateAssets(ASSETS);
});

const complete = (patch: string) => completeAt(client, patch);

/** The paths offered at the `|` in `patch`. */
async function pathsAt(patch: string): Promise<string[]> {
    const { items } = await complete(patch);
    return items.filter(({ kind }) => kind === 17).map(({ label }) => label);
}

describe('asset paths', () => {
    test('a voice of a .syx file is one item, and a lone voice its file', async () => {
        const { items } = await complete("$mi.sixOp('c3', '/dx7/|')");
        expect(items.map(({ detail, label }) => [label, detail])).toEqual([
            ['/dx7/rom1a.syx', 'DX7 voices: the first, E.PIANO 1'],
            ['/dx7/rom1a.syx#E.PIANO 1', 'DX7 voice 1 of 3: E.PIANO 1'],
            ['/dx7/rom1a.syx#BASS    3', 'DX7 voice 2 of 3: BASS    3'],
            ['/dx7/rom1a.syx#@2', 'DX7 voice 3 of 3: E.PIANO 1'],
            ['/dx7/lone.syx', 'DX7 voice BRASS 1'],
            ['/dx7/broken.syx', 'DX7 voices'],
        ]);
    });

    test('a # asks for voices too', async () => {
        const patch = "$mi.sixOp('c3', '/dx7/rom1a.syx#|')";
        const { accept, labels } = await completeAt(client, patch, typed('#'));
        expect(labels).toEqual(SYX);
        expect(accept('/dx7/rom1a.syx#@2')).toBe(
            "$mi.sixOp('c3', '/dx7/rom1a.syx#@2')",
        );
    });

    test('the bundled DX7 voices go by file', async () => {
        const { items } = await complete("$mi.sixOp('c3', 'builtin/dx7|')");
        expect(items.map(({ label }) => label)).toEqual(BUILTIN_VOICES);
        expect(items[0].detail).toBe(`DX7 voice ${BUILTIN_DX7_VOICES[0].name}`);
    });

    test('the bundled drawings are offered to $svg', async () => {
        const { items } = await complete("$svg('builtin/|', $ramp('20hz'))");
        expect(items.map(({ label }) => label)).toEqual(BUILTIN_SVGS);
        expect(items[0].detail).toBe('SVG drawing');
    });

    test('every asset is offered after a /, in place of the whole string', async () => {
        const { accept, items } = await complete("f('/wa|', 5)");
        expect(items.map(({ label }) => label)).toEqual(EVERY_PATH);
        expect(items.slice(0, 5).map(({ detail }) => detail)).toEqual([
            'Audio file',
            'Audio file',
            'Audio file',
            'Image',
            'Video',
        ]);
        expect(items.slice(0, 2).map(({ filterText }) => filterText)).toEqual([
            "'/wavs/kick.wav",
            "'/wavs/don't.wav",
        ]);
        expect(accept('/wavs/kick.wav')).toBe("f('/wavs/kick.wav', 5)");
    });

    test.each([
        ["$sampler('/wa|', 5)", `$sampler("/wavs/don't.wav", 5)`],
        ['$sampler("/wa|", 5)', `$sampler("/wavs/don't.wav", 5)`],
        ['$sampler(`/wa|`, 5)', "$sampler(`/wavs/don't.wav`, 5)"],
        ["$sampler('/|old.wav', 5)", `$sampler("/wavs/don't.wav", 5)`],
    ])('%s takes a path with a quote in it', async (patch, accepted) => {
        const { accept } = await complete(patch);
        expect(accept("/wavs/don't.wav")).toBe(accepted);
    });

    test.each([
        ["$sampler('/wa|", "$sampler('/wavs/kick.wav'"],
        ['$sampler(`/wa|', '$sampler(`/wavs/kick.wav`'],
        ["$sampler('/|wa", "$sampler('/wavs/kick.wav'wa"],
        [
            "a: $sampler('/wa|\nb: $saw('c2')",
            "a: $sampler('/wavs/kick.wav'\nb: $saw('c2')",
        ],
        ["a: $sampler('/wa|, 5)", "a: $sampler('/wavs/kick.wav', 5)"],
    ])(
        '%s is replaced from its quote to the cursor',
        async (patch, accepted) => {
            const { accept } = await complete(patch);
            expect(accept('/wavs/kick.wav')).toBe(accepted);
        },
    );

    test.each([
        'const f = (a: number): string => `${a}`\ny: $saw($`c`)',
        '/* `c` */',
        "y: $saw(it's)\n// don't `x",
        'y: $saw($`c`)',
        '// costs ${5} `now`',
        '// `',
    ])('a backtick that nothing closes is, above %j', async (below) => {
        const { accept } = await complete(`x: $sampler(\`/|\n${below}`);
        expect(accept('/wavs/kick.wav')).toBe(
            `x: $sampler(\`/wavs/kick.wav\`\n${below}`,
        );
        expect(await pathsAt(`x: $sampler(\`/|\n${below}`)).toEqual(WAVS);
    });

    test('the bundled files are offered after builtin/ or part of it', async () => {
        for (const start of ['b', 'builtin', 'builtin/', 'builtin/tables/be']) {
            expect(await pathsAt(`f('${start}|')`)).toEqual([
                ...BUILTIN_WAVS,
                ...BUILTIN_SVGS,
                ...BUILTIN_VOICES,
            ]);
        }
        const { accept, items } = await complete("$wavetable('c3', `b|`)");
        expect(items[0]).toMatchObject({
            detail: 'Audio file',
            filterText: `\`${BUILTIN_WAVS[0]}`,
        });
        expect(accept(BUILTIN_WAVS[0])).toBe(
            `$wavetable('c3', \`${BUILTIN_WAVS[0]}\`)`,
        );
    });

    test.each([
        "$sine('c4|')",
        "$sampler('|', 5)",
        "$sampler(|'/wa', 5)",
        "$sampler('/wa'|, 5)",
        '$sine(/|)',
        '$`/wa|`',
        "$'/wa|'",
        'f(`/wa|${1}`)',
        'f(`/wa|\n`)',
        'f(`/wa\n/wa|`',
        'f(`/wa|${1}`',
        'f(`/wa${1}/wa|\n`',
        '$`/wa|\n`)',
        "/* '/wa|' */",
        "// '/wa|'",
        "x(/'/wa|'/)",
    ])('%s is not where a path goes', async (patch) => {
        expect(await pathsAt(patch)).toEqual([]);
    });

    test.each([
        "$sampler('/wa|')",
        "/* don't */ $sampler('/wa|')",
        "x.replace(/'/g, '') + $sampler('/wa|')",
        "f(/[/']/, $sampler('/wa|'))",
        "f('it\\'s', $sampler('/wa|'))",
        "/*\n*/ $sampler('/wa|')",
        "i++ / 2; $sampler('/wa|')",
        "i++/2; $sampler('/wa|')",
        "return /'/.test(s) && $sampler('/wa|')",
    ])('%s is', async (patch) => {
        expect(await pathsAt(patch)).toEqual(WAVS);
    });
});

describe('the kind of file a call takes', () => {
    test.each([
        ["$sampler('/wa|', 5)", WAVS],
        ["$wavetable('c3', '/|')", WAVS],
        ["$wavetable('c3', 'builtin/|')", BUILTIN_WAVS],
        ["$grains('c3', 'builtin/|', 5)", BUILTIN_WAVS],
        ["$mi.sixOp('c3', '/dx7/|')", SYX],
        ["$saw('c3').wavetable('/|')", WAVS],
        ["$saw('c3')?.wavetable('/|')", WAVS],
        ["$sampler('/|' as any, 5)", WAVS],
        ["$sampler(('/|' satisfies string)!, 5)", WAVS],
        ["$sampler(path := '/|', 5)", WAVS],
        ["const p = $saw('c3')\np.wavetable('/|')", WAVS],
        ["$saw('c3').mi.sixOp('/|')", SYX],
        ["$wavMeta('/|')", WAVS],
        ["$v.image('/|')", ['/pictures/photo.png']],
        ["$v.video('/|')", ['/clips/loop.mp4']],
        ["$v.videoPlaylist(['/|'])", ['/clips/loop.mp4']],
        ["$v.videoPlaylist(['/a.mp4', '/|'])", ['/clips/loop.mp4']],
        ["$v.image('builtin/|')", []],
        ["$sampler('/wa|", WAVS],
        ["x: $sampler(`/wa|\ny: $saw('c2')", WAVS],
    ])('%s', async (patch, paths) => {
        expect(await pathsAt(patch)).toEqual(paths);
    });

    test.each([
        "$sampler($saw('c3'), '/|')",
        "const path = '/|'",
        "$sampler(['/|'], 5)",
        "$v.videoPlaylist('/|')",
        "$v.videoPlaylist([['/|']])",
        "$saw('/|')",
        "f('/|')",
        "$sampler['bind']('/|')",
    ])('%s does not tell, so every kind is offered', async (patch) => {
        expect(await pathsAt(patch)).toEqual(EVERY_PATH);
    });

    test.each([
        "$wavMeta('/wavs/kick.wav')",
        "$v.image('/pictures/photo.png')",
        "$v.video('/clips/loop.mp4')",
        "$v.videoPlaylist(['/clips/loop.mp4'])",
    ])('%s takes the path it is offered', async (patch) => {
        const uri = 'file:///asset-call.sl';
        client.open(uri, patch);
        expect(await client.diagnostics(uri)).toEqual([]);
        client.close(uri);
    });

    test("a string any file can go in keeps the checker's own values", async () => {
        const declare = "const pick = <T extends 'bright'>(v: T) => v\n";
        const bright = await complete(`${declare}pick('b|')`);
        expect(bright.labels).toContain('bright');
        expect(bright.labels).toContain(BUILTIN_WAVS[0]);
        expect(bright.accept('bright')).toBe(`${declare}pick('bright')`);
    });
});

test('paths are offered while the type checker is missing', async () => {
    const alone = await createLspTestClient({
        tscExecutablePath: '/no/such/tsc',
    });
    alone.server.updateAssets(ASSETS);
    const { labels } = await completeAt(alone, "f('/|')");
    expect(labels).toEqual(EVERY_PATH);
    await expect(completeAt(alone, '$s|')).rejects.toThrow();
    await alone.dispose();
});
