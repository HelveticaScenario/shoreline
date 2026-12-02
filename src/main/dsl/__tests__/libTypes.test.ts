/**
 * The generated DSL lib declares the collection types cleanly, and the
 * language server types patches with it the way the editor shows them.
 */

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import ts from 'typescript';
import type { Diagnostic } from 'vscode-languageserver-protocol';
import { LineIndex } from '@shoreline/lang';
import schemas from '@modular/core/schemas.json';
import { buildLibSource } from '../typescriptLibGen';
import {
    startServer,
    type TestServer,
} from '../../languageService/__tests__/languageServerHarness';

const LIB_FILE = '/modular/dsl-lib.d.ts';
const PATCH_FILE = '/modular/patch.ts';

const libSource = buildLibSource(schemas);

/** Every file but the patch is the same in each program, so each is parsed once. */
const sharedSourceFiles = new Map<string, ts.SourceFile | undefined>();

/** `patch` compiled against the DSL lib to check declaration integrity. */
function programFor(patch: string): ts.Program {
    const options: ts.CompilerOptions = {
        allowJs: true,
        allowNonTsExtensions: true,
        checkJs: true,
        lib: ['lib.esnext.d.ts'],
        noEmit: true,
        noImplicitAny: false,
        skipLibCheck: false,
        strict: true,
        target: ts.ScriptTarget.ESNext,
    };
    const files = new Map([
        [LIB_FILE, libSource],
        [PATCH_FILE, patch],
    ]);
    const base = ts.createCompilerHost(options);
    const host: ts.CompilerHost = {
        ...base,
        fileExists: (name) => files.has(name) || base.fileExists(name),
        getSourceFile: (name, language, ...rest) => {
            if (name === PATCH_FILE)
                return ts.createSourceFile(name, patch, language);
            if (!sharedSourceFiles.has(name)) {
                const text = files.get(name);
                sharedSourceFiles.set(
                    name,
                    text === undefined
                        ? base.getSourceFile(name, language, ...rest)
                        : ts.createSourceFile(name, text, language),
                );
            }
            return sharedSourceFiles.get(name);
        },
        readFile: (name) => files.get(name) ?? base.readFile(name),
    };
    return ts.createProgram([LIB_FILE, PATCH_FILE], options, host);
}

/** `found` as `file:line: message`. */
function format(found: readonly ts.Diagnostic[]): string[] {
    return found.map((d) => {
        const line = d.file
            ? `${d.file.fileName}:${d.file.getLineAndCharacterOfPosition(d.start ?? 0).line + 1}`
            : '?';
        return `${line}: ${ts.flattenDiagnosticMessageText(d.messageText, '\n')}`;
    });
}

/** Every diagnostic for `patch` against the DSL lib, the lib's own included. */
function diagnostics(patch: string): string[] {
    return format(ts.getPreEmitDiagnostics(programFor(patch)));
}

let server: TestServer;
beforeAll(async () => {
    server = await startServer();
}, 60_000);
afterAll(() => server.close());

const diagText = (d: Diagnostic): string =>
    typeof d.message === 'string' ? d.message : d.message.value;

/** The errors the language server reports in `patch`, as `line: message`. */
async function patchDiagnostics(patch: string): Promise<string[]> {
    const found = await server.diagnostics(await server.open(patch));
    return found
        .filter((d) => d.severity === 1)
        .map((d) => `${d.range.start.line + 1}: ${diagText(d)}`);
}

/** The label checks for `patch`, directly from `shoreline-lsp`. */
async function labelChecks(patch: string): Promise<Diagnostic[]> {
    const uri = await server.open(patch);
    return (await server.diagnostics(uri)).filter(
        (d) => d.source === 'shoreline' && d.severity === 1,
    );
}

/** `found` as the patch text each one is on. */
function flagged(patch: string, found: readonly Diagnostic[]): string[] {
    const lines = new LineIndex(patch);
    return found.map((d) => {
        const start = lines.offsetAt(
            d.range.start.line,
            d.range.start.character,
        );
        const end = lines.offsetAt(d.range.end.line, d.range.end.character);
        return patch.slice(start, end);
    });
}

describe('generated DSL lib', () => {
    test('declares the collection types cleanly', async () => {
        expect(libSource).not.toMatch(/^(<{7}|\|{7}|={7}|>{7})/m);
        expect(libSource).not.toMatch(/\bModuleOutput/);
        const collectionErrors = diagnostics('').filter((d) =>
            /Collection|TrackTap|Duplicate identifier|Cannot extend/.test(d),
        );
        expect(collectionErrors).toEqual([]);
    });

    test('collections index and iterate as one-lane collections', async () => {
        const patchErrors = await patchDiagnostics(`
                const [a, b] = $saw(['c3', 'e3']);
                out: a.amp(2);
                out2: b[0][0].add(1);
                for (const voice of $sine(['c3', 'g3'])) voice.scope();
                out3: $saw([a, b[0]]);
                $r($sine('1hz'), $sine('2hz')[0]).range(0, 1);
                $deferred(2)[1].set($sine('c3'));
                out4: $sine($clock._tempo.div(60));
                const tap = $trackTap('bass');
                tap[0].level.range(0, 1);
                for (const c of tap) c.panning.range(-1, 1);
                const seq = $('[c4,e4] [g4,b4]');
                out5: $perc(seq[1]);
                out6: $perc(seq[1]._trig);
                for (const voice of seq) voice._gate.scope();
            `);
        expect(patchErrors).toEqual([]);
    });

    test('arithmetic chains off collections, ranged collections and patterns', async () => {
        const patchErrors = await patchDiagnostics(`
                out: $sine('c3').add(1).sub(0.5).mul(2).div(4).exp(2);
                out2: $sine('1hz').range(0, 1).mul($('1 2'));
                out3: $('0 2 4').add(1);
            `);
        expect(patchErrors).toEqual([]);
    });

    test('concat joins collections of one type and keeps that type', async () => {
        const patchErrors = await patchDiagnostics(`
                out: $sine('c3').concat($saw('e3'));
                $sine('1hz').range(0, 1).concat($sine('2hz')).range(0, 5);
                const oscs = $enosc('c3').concat($enosc('g3'));
                out2: oscs._all;
                out3: $saw(oscs);
                const seq = $('c4 e4').concat($('g3 b3'));
                out4: $perc(seq._trig);
                seq.concat($('c5'))._gate.scope();
                const tap = $trackTap('bass').concat($trackTap('lead'));
                tap.level.range(0, 1);
            `);
        expect(patchErrors).toEqual([]);
    });

    test('a module with several outputs takes any signal in concat', async () => {
        expect(
            await patchDiagnostics(`
                $enosc('c3').concat($sine('c3'))._root.scope();
                out: $saw('c3').lpf('c5').concat($enosc('c3'))._24db;
                verb: $bus().lpf('c5').concat($sine('c3'));
            `),
        ).toEqual([]);
    });

    test('a pattern rejects a collection of another type in concat', async () => {
        expect(
            await patchDiagnostics(`$('c4').concat($enosc('c3'));`),
        ).toHaveLength(1);
    });

    test('$v.video exposes _playhead as an unbounded Collection, preserved by out/preview and dropped by chains', async () => {
        expect(
            await patchDiagnostics(`
                const clip = $v.video('/clips/loop.mp4');
                out: $sine(clip._playhead.mul(100));
                clip.out()._playhead.scope();
                clip.preview()._playhead.scope();
                $v.out(clip)._playhead.scope();
                $v.preview(clip)._playhead.scope();
                clip._playhead.range(0, 1, 0, 10).scope();
                clip.hue(clip._playhead).out();
            `),
        ).toEqual([]);
        expect(
            await patchDiagnostics(
                `$v.video('/clips/loop.mp4')._playhead.range(0, 1);`,
            ),
        ).toHaveLength(1);
        expect(
            await patchDiagnostics(
                `$v.video('/clips/loop.mp4').invert()._playhead;`,
            ),
        ).toHaveLength(1);
        expect(
            await patchDiagnostics(`$v.image('/pictures/a.png')._playhead;`),
        ).toHaveLength(1);
    });

    test('an arithmetic method needs its operand', async () => {
        const patchErrors = await patchDiagnostics(`out: $sine('c3').add();`);
        expect(patchErrors).toHaveLength(1);
    });

    test('an empty array takes the type of what it is given, and untyped names are any', async () => {
        expect(
            await patchDiagnostics(`
                const seqs = [];
                for (let i = 0; i < 3; i++) seqs.push($('c e g'));
                out: $sine(seqs).amp($perc(seqs));
                seqs[0].notAMethod();
                function voice(s) { return $saw(s); }
                let later;
                later = voice('c3');
            `),
        ).toEqual([expect.stringContaining("'notAMethod' does not exist")]);
    });
});

describe('track labels in the editor', () => {
    const labelErrors = patchDiagnostics;

    test("a bus track's name takes sends and has the bus's controls", async () => {
        expect(
            await labelErrors(`
verb: $bus().plate().wet(2).track({ gain: 3 })
echo: $bus().mi.chorus().delay(0.25)
const b = $bus()
room: b.pipe((s) => s.lpf('c5'))
kick: $sine('c1')
bass: $saw('c2').amp(kick.active).track({ sends: [verb, 2] })
lead: $saw('c3').track({ pan: kick.panning, sends: [verb, [echo, 2], room] }).scope()
pad: $sine('c4').amp(verb.active).gain(verb.level)
`),
        ).toEqual([]);
    });

    test('a track name reads above its label and holds its track', async () => {
        expect(
            await labelErrors(`
pad: $saw('c3').comp({ sidechain: kick })
const level = () => kick.level
kick: $sine('c1')
`),
        ).toEqual([]);
        expect(
            await labelErrors(`
bass: $saw('c2')
bass = $sine('c3')
`),
        ).toEqual([
            expect.stringContaining("3: Cannot assign to track 'bass'."),
        ]);
    });

    test("a bus track's name plays no audio", async () => {
        expect(
            await labelErrors(`
verb: $bus().plate()
pad: $sine('c4').amp($motionFollower(verb))
`),
        ).toHaveLength(1);
    });

    test('ranged chain results and concat keep a bus chain a bus', async () => {
        expect(
            await labelErrors(`
verb: $bus().reverb()
fold: $bus().fold(2).lpf('c5')
wide: $bus().concat($sine('c3'))
lead: $saw('c3').track({ sends: [verb, fold, wide] })
`),
        ).toEqual([]);
        expect(
            await labelErrors(`
a: $bus()
b: $bus().reverb().track({ sends: a })
`),
        ).toHaveLength(1);
        expect(
            await labelErrors(`
low: $bus().xover()._low
steep: $bus().lpf('c5')._24db.plate()
ladder: $bus().lpfLadder('c5')._12db
lead: $saw('c3').track({ sends: [low, steep, ladder] })
`),
        ).toEqual([]);
    });

    test('a send level is any signal but a track name', async () => {
        expect(
            await labelErrors(`
verb: $bus().plate()
kick: $sine('c1')
a: $saw('c3').track({ sends: [verb, 2] })
b: $saw('c3').track({ sends: [verb, $sine('1hz').range(0, 5)] })
c: $saw('c3').track({ sends: [[verb, $c(kick)], [verb, 'c4'], [verb, [1, 2]]] })
d: $saw('c3').track({ sends: [verb, kick.level] })
x: $bus().reverb().concat($sine('c3'))
`),
        ).toEqual([]);
        expect(
            await labelErrors(`
verb: $bus().plate()
kick: $sine('c1')
a: $saw('c3').track({ sends: [verb, kick] })
`),
        ).toHaveLength(1);
    });

    test('a signal that only reads a bus is not a send target', async () => {
        expect(
            await labelErrors(`
fx: $lpf($bus(), 'c5')
lead: $saw('c3').track({ sends: fx })
`),
        ).toHaveLength(1);
        expect(
            await labelErrors(`
fx: $bus().lpf('c5').range(0, 1, -5, 5)
lead: $saw('c3').track({ sends: fx })
`),
        ).toHaveLength(1);
    });

    test('a bus signal itself, and a bus track sending, are errors', async () => {
        expect(
            await labelErrors(`
const b = $bus()
verb: b.plate()
lead: $saw('c3').track({ sends: b })
`),
        ).toHaveLength(1);
        expect(
            await labelErrors(`
a: $bus()
b: $bus().track({ sends: a })
`),
        ).toHaveLength(1);
    });

    test('a name reads before its label', async () => {
        expect(
            await labelErrors(`
bass: $saw('c2').amp(kick)
kick: $sine('c1')
`),
        ).toEqual([]);
    });

    test('only a bus is a send target', async () => {
        expect(
            await labelErrors(`
kick: $sine('c1')
lead: $saw('c3').track({ sends: kick })
`),
        ).toHaveLength(1);
    });

    test('a track has no chain methods but scope', async () => {
        expect(
            await labelErrors(`lead: $saw('c3').track().lpf('c4')`),
        ).toHaveLength(1);
    });

    test('a name bound to an untyped value is a signal', async () => {
        expect(
            await labelErrors(`
function chain(s) { return s.lpf(1) }
lead: chain($saw('c3'))
lead.lpf(2)
`),
        ).toEqual([]);
    });

    test('a bus name sends before its label', async () => {
        expect(
            await labelErrors(`
lead: $saw('c3').track({ sends: verb })
verb: $bus().plate()
`),
        ).toEqual([]);
    });

    test('tracks that read each other both keep their type', async () => {
        expect(
            await labelErrors(`
kick: $sine('c1').amp(bass.active)
bass: $saw('c2').amp(kick.active)
kick.nothing
bass.nothing
`),
        ).toHaveLength(2);
    });

    test('labels are not reported as unused', async () => {
        expect(await labelErrors(`lead: $saw('c3')`)).toEqual([]);
    });

    test('a group chain is a group, and sends and nesting type-check', async () => {
        expect(
            await labelErrors(`
verb: $bus().plate()
kick$drums: $sine('c1').track({ sends: verb })
drums$rhythm: $group().reverb().lpf('c5').track({ gain: 3, sends: [verb, 2] })
rhythm$2: $group()
pad: $sine('c4').amp($motionFollower(drums)).amp(drums.active)
`),
        ).toEqual([]);
    });

    /** The label checks for `patch`, as the flagged text and message. */
    const suffixErrors = async (patch: string): Promise<string[]> => {
        const lines = new LineIndex(patch);
        return (await labelChecks(patch)).map((d) => {
            const start = lines.offsetAt(
                d.range.start.line,
                d.range.start.character,
            );
            const end = lines.offsetAt(d.range.end.line, d.range.end.character);
            return `${patch.slice(start, end)}: ${diagText(d)}`;
        });
    };

    test('a suffix naming a group is clean', async () => {
        expect(
            await suffixErrors(`
kick$drums: $sine('c1')
drums$rhythm: $group().reverb()
rhythm: $group()
`),
        ).toEqual([]);
    });

    test('a suffix naming a group that ends in a module with several outputs is clean', async () => {
        expect(
            await suffixErrors(`
kick$drums: $sine('c1')
drums$rhythm: $group().lpf('c7')
hat$rhythm: $noise()
rhythm: $group().lpfLadder('c6')._12db
`),
        ).toEqual([]);
    });

    test('a suffix naming a track that is not a group is flagged', async () => {
        expect(
            await suffixErrors(`
kick$bass: $sine('c1')
bass: $saw('c2')
hat$fx: $noise()
fx: $lpf($group(), 'c5')
`),
        ).toEqual([
            expect.stringMatching(/^bass: bass is not a group/),
            expect.stringMatching(/^fx: fx is not a group/),
        ]);
    });

    test('a group the editor cannot type is left to the run', async () => {
        expect(
            await suffixErrors(`
function fx(s) { return s.lpf('c5') }
kick$drums: $sine('c1')
drums: fx($group())
hat$perc: $noise().amp(perc.active)
perc: $group().amp(hat.active)
wide$pads: $sine('c4')
pads: $group().reverb().concat($sine('c3'))
`),
        ).toEqual([]);
    });

    test('a bus track with a group suffix is flagged', async () => {
        expect(
            await suffixErrors(`
verb$fx: $bus().plate()
fx: $group()
`),
        ).toEqual([expect.stringMatching(/^fx: verb is a bus/)]);
    });

    test('a label named after a global is flagged on its name', async () => {
        const patch = `Math: $saw('c2')\n_console$2: $sine('c3')\nlead: $saw('c3')`;
        expect(flagged(patch, await labelChecks(patch))).toEqual([
            'Math',
            'console',
        ]);
    });

    test('a soloed bus track is flagged on its prefix', async () => {
        const patch = `S_verb: $bus().reverb()\n_S_echo: $bus().delay(0.25).track({ gain: 2 })\n_fx: $bus()\nS_lead: $saw('c3')`;
        expect(flagged(patch, await labelChecks(patch))).toEqual(['S_', '_S_']);
    });
});
