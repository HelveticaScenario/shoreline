import { describe, expect, test } from 'vitest';
import type { languages } from 'monaco-editor';
import type { FileTreeEntry } from '../../../shared/ipcTypes';
import type { AssetKind } from '../../../shared/assetFiles';
import {
    WORKSPACE_PATH_MIME,
    installWorkspacePathDrop,
    quotePath,
    registerWorkspacePathCompletionProvider,
    stringLiteralAt,
    assetPaths,
    workspaceSuggestions,
} from './workspacePathCompletion';
import { createWorkspaceAssetIndex } from './workspaceAssetIndex';
import { BUILTIN_DX7_VOICES } from '../../../shared/builtinDx7';
import {
    BUILTIN_PREFIX,
    BUILTIN_SAMPLES,
    BUILTIN_DRAWINGS,
    BUILTIN_WAVETABLES,
} from '../../../shared/builtinAssets';

const TREE: FileTreeEntry[] = [
    { name: 'song.js', path: 'song.js', type: 'file', fileType: 'patch' },
    {
        name: 'wavs',
        path: 'wavs',
        type: 'directory',
        children: [
            {
                name: 'kick.wav',
                path: 'wavs/kick.wav',
                type: 'file',
                fileType: 'wav',
            },
            {
                name: "don't.wav",
                path: "wavs/don't.wav",
                type: 'file',
                fileType: 'wav',
            },
            {
                name: 'pads',
                path: 'wavs/pads',
                type: 'directory',
                children: [
                    {
                        name: 'warm.wav',
                        path: 'wavs/pads/warm.wav',
                        type: 'file',
                        fileType: 'wav',
                    },
                ],
            },
        ],
    },
    {
        name: 'photo.png',
        path: 'pictures/photo.png',
        type: 'file',
        fileType: 'image',
    },
    {
        name: 'loop.mp4',
        path: 'clips/loop.mp4',
        type: 'file',
        fileType: 'video',
    },
    {
        name: 'dx7',
        path: 'dx7',
        type: 'directory',
        children: ['rom1a', 'lone', 'broken'].map((name) => ({
            name: `${name}.syx`,
            path: `dx7/${name}.syx`,
            type: 'file' as const,
            fileType: 'syx' as const,
        })),
    },
];

describe('stringLiteralAt', () => {
    test('finds the literal holding a column, with its content columns', () => {
        const line = "$sampler('/wavs/k', 5)";
        expect(stringLiteralAt(line, 12)).toEqual({
            quote: "'",
            contentStart: 11,
            contentEnd: 18,
            closed: true,
        });
    });

    test('the column just inside either quote counts', () => {
        const line = `x("ab")`;
        expect(stringLiteralAt(line, 4)?.contentStart).toBe(4);
        expect(stringLiteralAt(line, 6)?.contentEnd).toBe(6);
        expect(stringLiteralAt(line, 3)).toBeNull();
    });

    test('skips escaped quotes and earlier literals', () => {
        const line = `f('it\\'s', "/a")`;
        expect(stringLiteralAt(line, 14)?.quote).toBe('"');
    });

    test('an unclosed literal runs to the end of the line', () => {
        expect(stringLiteralAt("f('/wa", 7)).toMatchObject({
            contentEnd: 7,
            closed: false,
        });
    });

    test('skips block comments and regular expressions before the literal', () => {
        const comment = "/* don't */ $sampler('/wa')";
        expect(stringLiteralAt(comment, 24)?.contentStart).toBe(23);
        const regex = "x.replace(/'/g, '') + $sampler('/wa')";
        expect(stringLiteralAt(regex, 34)?.contentStart).toBe(33);
        expect(stringLiteralAt("f(/[/']/, '/a')", 13)?.contentStart).toBe(12);
    });

    /** Whether the literal holding `'/wa'` on `line` is found. */
    const findsPath = (line: string) => {
        const quote = line.indexOf("'/wa");
        return stringLiteralAt(line, quote + 3)?.contentStart === quote + 2;
    };

    test('code after a comment closed from lines above is scanned', () => {
        expect(findsPath(" */ $sampler('/wa')")).toBe(true);
    });

    test('division after postfix ++, at line start and before a space', () => {
        expect(findsPath("i++ / 2; f('/wa')")).toBe(true);
        expect(findsPath("i++/2; f('/wa')")).toBe(true);
        expect(findsPath("/ 2 + f('/wa')")).toBe(true);
    });

    test('a slash after a keyword starts a regular expression', () => {
        expect(findsPath("return /'/.test(s) || f('/wa')")).toBe(true);
    });

    test('a slash after a value divides', () => {
        expect(stringLiteralAt("a / 2 + f('/x')", 13)?.contentStart).toBe(12);
    });

    test('nothing inside a block comment or regular expression', () => {
        expect(stringLiteralAt("/* '/a' */", 6)).toBeNull();
        expect(stringLiteralAt("x(/'/a'/)", 6)).toBeNull();
    });

    test('nothing inside a line comment', () => {
        expect(stringLiteralAt("// '/wavs/kick.wav'", 6)).toBeNull();
    });
});

describe('quotePath', () => {
    test('keeps the preferred quote when the path does not hold it', () => {
        expect(quotePath('/wavs/kick.wav', "'")).toBe("'/wavs/kick.wav'");
        expect(quotePath('/wavs/kick.wav', '"')).toBe('"/wavs/kick.wav"');
    });

    test('switches to the other quote when the path holds only the preferred one', () => {
        expect(quotePath("/wavs/don't.wav", "'")).toBe(`"/wavs/don't.wav"`);
        expect(quotePath('/wavs/say "hi".wav', '"')).toBe(
            `'/wavs/say "hi".wav'`,
        );
    });

    test('uses a template literal when the path holds both plain quotes', () => {
        expect(quotePath(`/wavs/it's "a".wav`, "'")).toBe(
            '`/wavs/it\'s "a".wav`',
        );
        expect(quotePath(`/wavs/it's "a".wav`, '"')).toBe(
            '`/wavs/it\'s "a".wav`',
        );
    });

    test('keeps the preferred quote and escapes it when the path holds all three', () => {
        expect(quotePath('/wavs/it\'s "a" `b`.wav', "'")).toBe(
            "'/wavs/it\\'s \"a\" `b`.wav'",
        );
        expect(quotePath('/wavs/it\'s "a" ${b}.wav', '"')).toBe(
            '"/wavs/it\'s \\"a\\" ${b}.wav"',
        );
    });

    test('in a template literal, a path holding a backtick or ${ takes a plain quote', () => {
        expect(quotePath('/wavs/`b`.wav', '`')).toBe("'/wavs/`b`.wav'");
        expect(quotePath("/wavs/${'b'}.wav", '`')).toBe('"/wavs/${\'b\'}.wav"');
    });

    test('a template literal escapes backticks and ${ when the path holds every quote', () => {
        expect(quotePath('/wavs/\'"`${x}.wav', '`')).toBe(
            '`/wavs/\'"\\`\\${x}.wav`',
        );
    });

    test('a backslash before ${ in a template literal stays a backslash', () => {
        expect(quotePath('/a\'"\\${b}.wav', '`')).toBe('`/a\'"\\\\\\${b}.wav`');
    });

    test('escapes backslashes', () => {
        expect(quotePath('/wavs/a\\b.wav', "'")).toBe("'/wavs/a\\\\b.wav'");
    });

    test('the result evaluates back to the path', () => {
        for (const path of [
            "/a'b.wav",
            '/a"b.wav',
            `/a'b"c.wav`,
            '/a\\b.wav',
            '/a`${b}`.wav',
            '/a\'b"c`d${e}.wav',
            '/a\\${b}.wav',
            '/a\'"\\${b}.wav',
            '/a\'"`\\${b}\\`.wav',
        ]) {
            for (const q of ["'", '"', '`']) {
                // eslint-disable-next-line no-new-func
                expect(new Function(`return ${quotePath(path, q)}`)()).toBe(
                    path,
                );
            }
        }
    });
});

test('assetPaths lists every asset with its kind, rooted at /', () => {
    expect(assetPaths(TREE)).toEqual([
        { path: '/wavs/kick.wav', kind: 'wav' },
        { path: "/wavs/don't.wav", kind: 'wav' },
        { path: '/wavs/pads/warm.wav', kind: 'wav' },
        { path: '/pictures/photo.png', kind: 'image' },
        { path: '/clips/loop.mp4', kind: 'video' },
        { path: '/dx7/rom1a.syx', kind: 'syx' },
        { path: '/dx7/lone.syx', kind: 'syx' },
        { path: '/dx7/broken.syx', kind: 'syx' },
    ]);
});

const VOICES = [
    { path: '/dx7/rom1a.syx', names: ['E.PIANO 1', 'BASS    3', 'E.PIANO 1'] },
    { path: '/dx7/lone.syx', names: ['BRASS 1'] },
];

function makeProvider(kind?: AssetKind): languages.CompletionItemProvider {
    let captured: languages.CompletionItemProvider | undefined;
    const monaco = {
        languages: {
            CompletionItemKind: { File: 20 },
            registerCompletionItemProvider: (
                _lang: string,
                p: languages.CompletionItemProvider,
            ) => {
                captured = p;
                return { dispose: () => {} };
            },
        },
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any;
    registerWorkspacePathCompletionProvider(
        monaco,
        async () => workspaceSuggestions(assetPaths(TREE), VOICES),
        async () => kind,
    );
    return captured!;
}

async function complete(line: string, column: number, kind?: AssetKind) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const any = {} as any;
    return (await makeProvider(kind).provideCompletionItems(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        { getLineContent: () => line } as any,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        { lineNumber: 1, column } as any,
        any,
        any,
    )) as languages.CompletionList | undefined;
}

describe('workspace path completion', () => {
    test('offers each voice of a .syx file, and a lone voice as its file', async () => {
        const list = await complete("$mi.sixOp('c3', '/dx7/')", 23);
        const syx = list?.suggestions.filter((s) =>
            (s.label as string).startsWith('/dx7/'),
        );
        expect(syx?.map((s) => [s.insertText, s.detail])).toEqual([
            ["'/dx7/rom1a.syx'", 'DX7 voices: the first, E.PIANO 1'],
            ["'/dx7/rom1a.syx#E.PIANO 1'", 'DX7 voice 1 of 3: E.PIANO 1'],
            ["'/dx7/rom1a.syx#BASS    3'", 'DX7 voice 2 of 3: BASS    3'],
            ["'/dx7/rom1a.syx#@2'", 'DX7 voice 3 of 3: E.PIANO 1'],
            ["'/dx7/lone.syx'", 'DX7 voice BRASS 1'],
            ["'/dx7/broken.syx'", 'DX7 voices'],
        ]);
    });

    test('offers the bundled DX7 voices by file', async () => {
        const list = await complete("$mi.sixOp('c3', 'builtin/dx7')", 29);
        expect(list?.suggestions).toContainEqual(
            expect.objectContaining({
                insertText: `'${BUILTIN_DX7_VOICES[0].path}'`,
                detail: `DX7 voice ${BUILTIN_DX7_VOICES[0].name}`,
            }),
        );
    });

    test('offers every asset in a literal starting with /, replacing the literal', async () => {
        const all = await complete("$sampler('/wa', 5)", 13);
        // The .syx files have a test of their own.
        const list = all && {
            suggestions: all.suggestions.filter(
                (s) => !(s.label as string).startsWith('/dx7/'),
            ),
        };
        expect(list?.suggestions.map((s) => s.insertText)).toEqual([
            "'/wavs/kick.wav'",
            `"/wavs/don't.wav"`,
            "'/wavs/pads/warm.wav'",
            "'/pictures/photo.png'",
            "'/clips/loop.mp4'",
        ]);
        expect(list?.suggestions.map((s) => s.detail)).toEqual([
            'WAV file',
            'WAV file',
            'WAV file',
            'Image',
            'Video',
        ]);
        expect(list?.suggestions.map((s) => s.filterText)).toEqual([
            "'/wavs/kick.wav",
            "'/wavs/don't.wav",
            "'/wavs/pads/warm.wav",
            "'/pictures/photo.png",
            "'/clips/loop.mp4",
        ]);
        expect(list?.suggestions[0].range).toMatchObject({
            startColumn: 10,
            endColumn: 15,
        });
    });

    test('in a double-quoted literal, a path with a double quote switches to single', async () => {
        const tree: FileTreeEntry[] = [
            {
                name: 'a"b.wav',
                path: 'a"b.wav',
                type: 'file',
                fileType: 'wav',
            },
        ];
        let captured: languages.CompletionItemProvider | undefined;
        registerWorkspacePathCompletionProvider(
            {
                languages: {
                    CompletionItemKind: { File: 20 },
                    registerCompletionItemProvider: (
                        _l: string,
                        p: languages.CompletionItemProvider,
                    ) => {
                        captured = p;
                        return { dispose: () => {} };
                    },
                },
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
            } as any,
            async () => workspaceSuggestions(assetPaths(tree), []),
        );
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const any = {} as any;
        const list = (await captured!.provideCompletionItems(
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            { getLineContent: () => '$sampler("/")' } as any,
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            { lineNumber: 1, column: 12 } as any,
            any,
            any,
        )) as languages.CompletionList;
        expect(list.suggestions[0].insertText).toBe(`'/a"b.wav'`);
    });

    test('in an unclosed literal, replaces from the opening quote up to the cursor', async () => {
        const list = await complete("$sampler('/wa", 14);
        expect(list?.suggestions[0].range).toMatchObject({
            startColumn: 10,
            endColumn: 14,
        });
    });

    test('offers the bundled files in a literal starting with builtin/ or part of it', async () => {
        const builtins = [
            ...BUILTIN_WAVETABLES,
            ...BUILTIN_SAMPLES,
            ...BUILTIN_DRAWINGS,
            ...BUILTIN_DX7_VOICES,
        ].map((a) => `'${a.path}'`);
        for (const typed of ['b', 'builtin', 'builtin/', 'builtin/tables/be']) {
            const line = `$wavetable('c3', '${typed}')`;
            const list = await complete(line, 19 + typed.length);
            expect(list?.suggestions.map((s) => s.insertText)).toEqual(
                builtins,
            );
        }
        const list = await complete("$wavetable('c3', 'b')", 20);
        expect(list?.suggestions[0]).toMatchObject({
            detail: 'WAV file',
            filterText: `'${BUILTIN_WAVETABLES[0].path}`,
            range: { startColumn: 18, endColumn: 21 },
        });
    });

    test('a literal starting with / offers no bundled files', async () => {
        const list = await complete("$sampler('/', 5)", 12);
        expect(
            list?.suggestions.some((s) =>
                s.insertText.slice(1).startsWith(BUILTIN_PREFIX),
            ),
        ).toBe(false);
    });

    test('offers nothing in an empty literal or one starting with anything else', async () => {
        expect(await complete("$sine('c4')", 9)).toBeUndefined();
        expect(await complete("$sampler('', 5)", 11)).toBeUndefined();
    });

    test('a literal its call takes one kind of file in offers that kind', async () => {
        const wavs = await complete("$sampler('/', 5)", 12, 'wav');
        expect(wavs?.suggestions.map((s) => s.insertText)).toEqual([
            "'/wavs/kick.wav'",
            `"/wavs/don't.wav"`,
            "'/wavs/pads/warm.wav'",
        ]);
        const voices = await complete("$mi.sixOp('c3', '/')", 19, 'syx');
        expect(
            voices?.suggestions.every((s) =>
                (s.label as string).startsWith('/dx7/'),
            ),
        ).toBe(true);
        expect(voices?.suggestions).toHaveLength(6);
        const images = await complete("$v.image('/')", 12, 'image');
        expect(images?.suggestions.map((s) => s.insertText)).toEqual([
            "'/pictures/photo.png'",
        ]);
        const builtinWavs = await complete(
            "$wavetable('c3', 'builtin/')",
            27,
            'wav',
        );
        expect(builtinWavs?.suggestions.map((s) => s.insertText)).toEqual(
            [...BUILTIN_WAVETABLES, ...BUILTIN_SAMPLES].map(
                (a) => `'${a.path}'`,
            ),
        );
        const drawings = await complete(
            "$svg('builtin/', $ramp('20hz'))",
            15,
            'drawing',
        );
        expect(drawings?.suggestions.map((s) => s.insertText)).toEqual(
            BUILTIN_DRAWINGS.map((a) => `'${a.path}'`),
        );
    });

    test('offers nothing outside a literal', async () => {
        expect(await complete('$sine(/)', 8)).toBeUndefined();
    });
});

describe('dropping a workspace path', () => {
    function dropOnto(line: string, column: number, path = '/wavs/kick.wav') {
        const listeners: Record<string, (e: DragEvent) => void> = {};
        let current = line;
        const editor = {
            getContainerDomNode: () => ({
                addEventListener: (
                    type: string,
                    fn: (e: DragEvent) => void,
                ) => {
                    listeners[type] = fn;
                },
                removeEventListener: () => {},
            }),
            getModel: () => ({ getLineContent: () => current }),
            getTargetAtClientPoint: () => ({
                position: { lineNumber: 1, column },
            }),
            focus: () => {},
            setPosition: () => {},
            executeEdits: (
                _source: string,
                edits: {
                    range: { startColumn: number; endColumn: number };
                    text: string;
                }[],
            ) => {
                const [{ range, text }] = edits;
                current =
                    current.slice(0, range.startColumn - 1) +
                    text +
                    current.slice(range.endColumn - 1);
            },
        };
        installWorkspacePathDrop(
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            editor as any,
            () => "'",
        );
        const event = {
            dataTransfer: {
                types: [WORKSPACE_PATH_MIME],
                getData: () => path,
            },
            preventDefault: () => {},
            stopPropagation: () => {},
            clientX: 0,
            clientY: 0,
        } as unknown as DragEvent;
        listeners.drop(event);
        return current;
    }

    test('onto a string literal, replaces its contents', () => {
        expect(dropOnto("$sampler('/wavs/old.wav', 5)", 14)).toBe(
            "$sampler('/wavs/kick.wav', 5)",
        );
    });

    test('onto a literal, a path holding its quote switches quotes', () => {
        expect(dropOnto("$sampler('/old.wav', 5)", 13, "/don't.wav")).toBe(
            `$sampler("/don't.wav", 5)`,
        );
    });

    test('onto a double-quoted literal, the preferred quote wins', () => {
        expect(dropOnto(`$sampler("/old.wav", 5)`, 13)).toBe(
            "$sampler('/wavs/kick.wav', 5)",
        );
    });

    test('a path holding both plain quotes drops as a template literal', () => {
        expect(dropOnto(`$sampler("/old.wav", 5)`, 13, `/it's "x".wav`)).toBe(
            '$sampler(`/it\'s "x".wav`, 5)',
        );
    });

    test('elsewhere, inserts a quoted path', () => {
        expect(dropOnto('$sampler(, 5)', 10)).toBe(
            "$sampler('/wavs/kick.wav', 5)",
        );
    });
});

describe('the workspace asset index', () => {
    function source() {
        const calls = { listFiles: 0, listSyxVoices: 0 };
        let changed: () => void = () => {};
        return {
            calls,
            change: () => changed(),
            source: {
                listFiles: async () => {
                    calls.listFiles++;
                    return TREE;
                },
                listSyxVoices: async (paths: string[]) => {
                    calls.listSyxVoices++;
                    return VOICES.filter((v) => paths.includes(v.path));
                },
                onTreeChange: (callback: () => void) => {
                    changed = callback;
                    return () => {};
                },
            },
        };
    }

    test('reads the workspace once until its files change', async () => {
        const { calls, change, source: s } = source();
        const index = createWorkspaceAssetIndex(s);
        const first = await index.suggestions();
        expect(await index.suggestions()).toBe(first);
        expect(calls).toEqual({ listFiles: 1, listSyxVoices: 1 });
        expect(first.map((x) => x.path)).toContain('/dx7/rom1a.syx#BASS    3');
        change();
        await index.suggestions();
        expect(calls).toEqual({ listFiles: 2, listSyxVoices: 2 });
    });

    test('a failed read is tried again', async () => {
        const { source: s } = source();
        let fail = true;
        const index = createWorkspaceAssetIndex({
            ...s,
            listFiles: async () => {
                if (fail) throw new Error('gone');
                return TREE;
            },
        });
        expect(await index.suggestions()).toEqual([]);
        fail = false;
        expect((await index.suggestions()).length).toBeGreaterThan(0);
    });
});
