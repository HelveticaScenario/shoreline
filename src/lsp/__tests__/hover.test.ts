import { describe, expect, test } from 'vitest';
import { resolvePrettierOptions } from '../../shared/dsl/prettierOptions';
import type {
    Hover,
    MarkupContent,
    SignatureHelp,
} from 'vscode-languageserver-protocol';
import { atCursor, shown } from './cursorText';
import { client, startClient } from './sharedClient';

let opened = 0;

startClient();

async function ask<T>(method: string, marked: string): Promise<T> {
    const { position, text } = atCursor(marked);
    const uri = `file:///hover-${opened++}.sl`;
    client.open(uri, text);
    const answer = await client.request<T>(`textDocument/${method}`, {
        position,
        textDocument: { uri },
    });
    client.close(uri);
    return answer;
}

async function hover(marked: string): Promise<string | null> {
    const found = await ask<Hover | null>('hover', marked);
    return found && (found.contents as MarkupContent).value;
}

/** The call signature help shows, and the parameter it points at. */
async function signature(marked: string): Promise<string | null> {
    const help = await ask<SignatureHelp | null>('signatureHelp', marked);
    if (!help) {
        return null;
    }
    const { label } = help.signatures[help.activeSignature ?? 0];
    return `${/^[^(<]*/.exec(label)![0]} ${help.activeParameter}`;
}

const code = (text: string) => `\`\`\`typescript\n${text}\n\`\`\``;

describe('hover on $cycle', () => {
    test('shows `lanes` for an ordinary pattern', async () => {
        expect(await hover('$cyc|le($`c4 e4`)')).toContain('(1–64)');
    });

    test('shows the kit form, which has no `lanes`, for a kit', async () => {
        const kitHover = await hover('$cyc|le($`bd sd`.kit())');
        expect(kitHover).toContain('KitOutputs');
        expect(kitHover).not.toContain('(1–64)');
    });
});

describe('hover on a := name', () => {
    test.each([
        ['bass: $saw(s|eq := $`c2 e2`)', 'seq: Pattern'],
        ['bass: $saw(|seq := $`c2 e2`)', 'seq: Pattern'],
        ['bass: $saw(seq| := $`c2 e2`)', 'seq: Pattern'],
        ["bass: $saw(n|ote := 'c4')", 'note: "c4"'],
        ["bass: $saw(p|air := $sine('c4'))", 'pair: CollectionWithRange'],
        ['const f = (a: number) => $saw(o|ut := a)', 'out: number'],
        ['bass: $saw(a := (b|b := 220))', 'bb: 220'],
        ['bass: $saw(n|um: number := 220)', 'num: number'],
        ['bass: $saw(f|req := 220).amp(freq)', 'freq: 220'],
        ['bass: $saw(freq := 220).amp(f|req)', 'freq: 220'],
        ['bass: $saw(freq: number := 220).amp(fr|eq)', 'freq: number'],
        [
            'bass: {\n  const f = () => $saw(n|otes)\n  $saw(notes := $`c2`)\n}',
            'notes: Pattern',
        ],
        ['function f() {\n  return $saw(x := 2).amp(x|)\n}', 'x: 2'],
        ['const v = $hzToV(f|req := 220)', 'freq: 220'],
        [
            'a: $keyframes([0, 5], r|ise := { playhead: 1 }).amp($keyframes([0, 1], rise))',
            'rise: { playhead: number; }',
        ],
    ])('%s shows %s', async (marked, text) => {
        expect((await hover(marked))?.trim()).toBe(code(text));
    });

    test('a use and the name show the same', async () => {
        const at = await hover('bass: $saw(s|eq := $`c2`).amp($perc(seq))');
        const use = await hover('bass: $saw(seq := $`c2`).amp($perc(s|eq))');
        expect(at?.trim()).toBe(use?.trim());
    });

    test('the range is the name', async () => {
        const marked = 'bass: $saw(s|eq := $`c2`)';
        const found = await ask<Hover>('hover', marked);
        expect(shown(atCursor(marked).text, found.range!)).toBe('0:11 seq');
    });
});

describe('hover on a track', () => {
    test.each([
        ['S_ki|ck: $saw(1)', 'const kick: TrackTap'],
        ['|S_kick: $saw(1)', 'const kick: TrackTap'],
        ['drums: $group()\nkick$dr|ums: $saw(1)', 'const drums: GroupTap'],
        ['ve|rb: $bus()', 'const verb: BusTap'],
        ['dru|ms: $group()', 'const drums: GroupTap'],
        ['ba|ck: $v.osc(10)', 'const back: VideoTrackTap'],
        ['back: $v.osc(10)\nglow: ba|ck.hue(1)', 'const back: VideoTrackTap'],
        // A track that can still be a sound or a picture.
        ['a|a: aa.', 'const aa: TrackTap & VideoTrackTap'],
        ['aa: aa.\nconst b|b = aa', 'const bb: TrackTap & VideoTrackTap'],
        // Tracks that read each other.
        [
            'a|a: $bus((mix) => mix.amp(bb))\nbb: $bus((mix) => mix.amp(aa))',
            'const aa: BusTap',
        ],
        [
            'const f = () => $saw(1).amp(aa)\na|a: f().amp(bb)\nbb: $saw(aa)',
            'const aa: TrackTap',
        ],
    ])('%s shows %s', async (marked, text) => {
        expect(await hover(marked)).toContain(code(text));
    });

    test('no name the patch does not have is shown anywhere in it', async () => {
        const text = [
            'const make = () => $saw(lead)',
            'drums: $group()',
            'kick$drums: $saw(seq := $`c2`).amp($perc(seq))',
            'lead: make().amp(kick)',
            'verb: $bus((mix) => mix.plate().amp(lead))',
            'const all = { drums, kick, lead, verb }',
        ].join('\n');
        for (let i = 0; i < text.length; i++) {
            const marked = `${text.slice(0, i)}|${text.slice(i)}`;
            const found = await hover(marked);
            expect(found ?? '', marked).not.toContain('__');
        }
    });
});

describe('documentation', () => {
    const patch = [
        '/**',
        ' * Like {@link $saw} on {@link Pattern the pattern}, {@link Map}, {@link q}.',
        ' * @example',
        " * const a = 'x'",
        ' * @example',
        ' * ```js',
        " * re = /'/; b = 'x'; p = $`<${a}>`; r = 'z'",
        ' * ```',
        ' */',
        'const q| = (a: number): "x" => "x"',
    ].join('\n');

    test('a link opens the Docs page of its name, and no link opens a file', async () => {
        const value = await hover(patch);
        const links = [
            ...value!.matchAll(
                /\[([^\]]*)\]\(command:shoreline\.openDocs\?([^)]*)\)/g,
            ),
        ].map(([, text, target]) => [
            text,
            JSON.parse(decodeURIComponent(target)),
        ]);
        expect(links).toEqual([
            ['$saw', [{ name: '$saw', symbolType: 'module' }]],
            ['the pattern', [{ name: 'Pattern', symbolType: 'type' }]],
        ]);
        expect(value).toContain(', Map, q.');
        expect(value).not.toContain('file:');
    });

    test.each([
        [
            '{@link $saw | a [x] b}',
            `[a \\[x\\] b](command:shoreline.openDocs?${encodeURIComponent('[{"name":"$saw","symbolType":"module"}]')})`,
        ],
        [
            '{@linkcode $saw | a [x] b}',
            `[\`a [x] b\`](command:shoreline.openDocs?${encodeURIComponent('[{"name":"$saw","symbolType":"module"}]')})`,
        ],
        ['{@linkplain Map | m [a](b)}', 'm \\[a\\](b)'],
        ['{@link Map | m [a](b)}', 'm \\[a\\](b)'],
        ['{@link q | a ] b}', 'a \\] b'],
        ['from [0, 5) like {@link q}', 'from [0, 5) like q'],
        ['{@link q | a [ b}', ' b'],
    ])('%s shows its text and no file', async (link, expected) => {
        const text = `const q = 1\n/** ${link} */ const r = q`;
        const uri = `file:///hover-${opened++}.sl`;
        client.open(uri, text);
        const { contents } = await client.request<Hover>('textDocument/hover', {
            position: {
                character: text.split('\n')[1].indexOf('r = q'),
                line: 1,
            },
            textDocument: { uri },
        });
        client.close(uri);
        const { value } = contents as MarkupContent;
        expect(value).toContain(expected);
        expect(value).not.toContain('file:');
    });

    test.each([
        [
            'single',
            "const a = 'x'",
            "re = /'/; b = 'x'; p = $`<${a}>`; r = 'z'",
        ],
        [
            'double',
            'const a = "x"',
            're = /\'/; b = "x"; p = $`<${a}>`; r = "z"',
        ],
        [
            'backtick',
            'const a = `x`',
            "re = /'/; b = `x`; p = $`<${a}>`; r = `z`",
        ],
    ] as const)(
        'examples are in %s quotes, and the signature as it is',
        async (style, first, second) => {
            client.server.updateSettings(
                resolvePrettierOptions({ quotes: style }),
            );
            const value = await hover(patch);
            client.server.updateSettings(resolvePrettierOptions());
            expect(value).toContain(`\`\`\`js\n${first}\n\`\`\``);
            expect(value).toContain(`\`\`\`js\n${second}\n\`\`\``);
            expect(value).toContain(code('const q: (a: number) => "x"'));
        },
    );

    describe.each([
        ['$saw', 'a module whose docs link to others'],
        ['$signal', 'a module whose docs link nowhere'],
        ['$buffer', 'a module with no example'],
        ['$enosc', 'a module with outputs'],
        ['$tr808.kick', 'a namespaced module whose docs link to others'],
        ['$tr808.snare', 'a namespaced module whose docs link nowhere'],
        ['$mi.chorus', 'a module of $mi'],
        ['$delay', 'a module the DSL builds'],
    ])('%s, %s,', (name) => {
        test.each(['', '()', '(1)'])(
            'hovers as its name with %j after it',
            async (call) => {
                const dot = name.lastIndexOf('.') + 1;
                const value = await hover(
                    `t: ${name.slice(0, dot)}|${name.slice(dot)}${call}`,
                );
                expect(value).toContain(name.slice(dot));
                expect(value).not.toMatch(/__sl|__Sl|file:/);
            },
        );
    });

    test.each(['$saw(1)', '$sine(1).lpf(1)'])(
        '%s names its module',
        async (call) => {
            const at = call.lastIndexOf('(') - 1;
            const value = await hover(
                `t: ${call.slice(0, at)}|${call.slice(at)}`,
            );
            expect(value).toContain('command:shoreline.openDocs');
        },
    );
});

describe('signature help', () => {
    test.each([
        ['kick: $saw(|)', '$saw 0'],
        ['kick: $saw(220, |)', '$saw 1'],
        ['$saw(|220)', '$saw 0'],
        ['const x = $saw(2|20)', '$saw 0'],
        ["kick: $saw('c2').lpf(|)", 'lpf 0'],
        ["kick: $saw('c2').lpf(1, |2)", 'lpf 1'],
        ['kick: $saw(220).amp($perc(|))', '$perc 0'],
        // A := value is in the call around it.
        ['kick: $saw(n := 2|20)', '$saw 0'],
        ['kick: $saw(1, n := |220)', '$saw 1'],
        ['kick: $saw(a := (b := 2|20))', '$saw 0'],
        ['kick: $saw(n := $sine(2|20))', '$sine 0'],
        ['kick: $saw(n: number := 2|20)', '$saw 0'],
        // So are its name, its type and its operator.
        ['a: $saw(|x := 1)', '$saw 0'],
        ['a: $saw(x| := 1)', '$saw 0'],
        ['a: $saw(x |:= 1)', '$saw 0'],
        ['a: $saw(x :|= 1)', '$saw 0'],
        ['a: $saw(x :=| 1)', '$saw 0'],
        ['a: $saw(1, x|x := 1)', '$saw 1'],
        ['a: $saw(1, xx: num|ber := 1)', '$saw 1'],
        ['a: $saw(1, n := $sine(x|x := 1))', '$sine 0'],
        ['a: $saw(1, (n := (x|x := 1)))', '$saw 1'],
        ['a: $saw(x :=| )', '$saw 0'],
        ['a: (n |:= 220)', null],
        // A track's value is in no call.
        ['kick: 22|0', null],
        ['kick: $saw(220)|', null],
        ['kick: (n := 2|20)', null],
    ])('%s is %s', async (marked, expected) => {
        expect(await signature(marked)).toBe(expected);
    });

    test('its documentation links to the Docs page', async () => {
        const help = await ask<SignatureHelp>('signatureHelp', 'k: $saw(|)');
        const [found] = help.signatures;
        const docs = (found.documentation as MarkupContent).value;
        expect(docs).toContain('command:shoreline.openDocs?');
        expect(docs).not.toContain('file:');
        expect(found.parameters?.length).toBe(2);
    });

    test('no generated call is shown anywhere in a patch', async () => {
        const text = [
            'drums: $group()',
            "kick$drums: $saw(seq := $`c2`).amp($perc(seq)).amp(v := 'c4')",
            'lead: $mix([a := $sine(seq), kick])',
        ].join('\n');
        for (let i = 0; i < text.length; i++) {
            const marked = `${text.slice(0, i)}|${text.slice(i)}`;
            expect((await signature(marked)) ?? '', marked).not.toContain('__');
        }
    });
});
