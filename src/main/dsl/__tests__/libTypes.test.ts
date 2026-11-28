/**
 * The generated DSL lib declares the collection types cleanly and types
 * patches the way the editor shows them, with the compiler options the editor
 * uses.
 */

import { describe, expect, test } from 'vitest';
import ts from 'typescript';
import schemas from '@modular/core/schemas.json';
import { buildLibSource } from '../typescriptLibGen';
import {
    EDITOR_COMPILER_OPTIONS,
    isImplicitAnyError,
} from '../../../shared/dsl/compilerOptions';
import {
    bindingKinds,
    busSoloDiagnostics,
    globalNames,
    groupSuffixDiagnostics,
    globalNameDiagnostics,
    trackLabelView,
} from '../../../shared/dsl/trackLabelBindings';

const LIB_FILE = '/modular/dsl-lib.d.ts';
const PATCH_FILE = '/modular/patch.js';

const libSource = buildLibSource(schemas);

/** Every file but the patch is the same in each program, so each is parsed once. */
const sharedSourceFiles = new Map<string, ts.SourceFile | undefined>();

/** `patch` compiled against the DSL lib, as the editor compiles it. */
function programFor(patch: string): ts.Program {
    const options: ts.CompilerOptions = {
        ...EDITOR_COMPILER_OPTIONS,
        lib: ['lib.esnext.d.ts'],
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

/**
 * The diagnostics in `patch` itself. Checking only the patch leaves the rest of
 * the lib unchecked, which is most of a full check's time.
 */
function patchDiagnostics(patch: string): string[] {
    const program = programFor(patch);
    const file = program.getSourceFile(PATCH_FILE);
    return format([
        ...program.getSyntacticDiagnostics(file),
        ...program
            .getSemanticDiagnostics(file)
            .filter((d) => !isImplicitAnyError(d.code)),
    ]);
}

describe('generated DSL lib', () => {
    test('declares the collection types cleanly', () => {
        expect(libSource).not.toMatch(/^(<{7}|\|{7}|={7}|>{7})/m);
        expect(libSource).not.toMatch(/\bModuleOutput/);
        const collectionErrors = diagnostics('').filter((d) =>
            /Collection|TrackTap|Duplicate identifier|Cannot extend/.test(d),
        );
        expect(collectionErrors).toEqual([]);
    });

    test('collections index and iterate as one-lane collections', () => {
        const patchErrors = patchDiagnostics(`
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

    test('arithmetic chains off collections, ranged collections and patterns', () => {
        const patchErrors = patchDiagnostics(`
                out: $sine('c3').add(1).sub(0.5).mul(2).div(4).exp(2);
                out2: $sine('1hz').range(0, 1).mul($('1 2'));
                out3: $('0 2 4').add(1);
            `);
        expect(patchErrors).toEqual([]);
    });

    test('concat joins collections of one type and keeps that type', () => {
        const patchErrors = patchDiagnostics(`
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

    test('a module with several outputs takes any signal in concat', () => {
        expect(
            patchDiagnostics(`
                $enosc('c3').concat($sine('c3'))._root.scope();
                out: $saw('c3').lpf('c5').concat($enosc('c3'))._24db;
                verb: $bus().lpf('c5').concat($sine('c3'));
            `),
        ).toEqual([]);
    });

    test('a pattern rejects a collection of another type in concat', () => {
        expect(patchDiagnostics(`$('c4').concat($enosc('c3'));`)).toHaveLength(
            1,
        );
    });

    test('an arithmetic method needs its operand', () => {
        const patchErrors = patchDiagnostics(`out: $sine('c3').add();`);
        expect(patchErrors).toHaveLength(1);
    });

    test('an empty array takes the type of what it is given, and untyped names are any', () => {
        expect(
            patchDiagnostics(`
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
    /** Patch errors with the label bindings the editor's worker appends. */
    const labelErrors = (patch: string): string[] => {
        const lines = patch.split('\n').length;
        return patchDiagnostics(trackLabelView(ts, patch).text).filter((d) => {
            const at = /^\/modular\/patch\.js:(\d+):/.exec(d);
            return at !== null && Number(at[1]) <= lines;
        });
    };

    test("a bus track's name takes sends and has the bus's controls", () => {
        expect(
            labelErrors(`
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

    test("a bus track's name plays no audio", () => {
        expect(
            labelErrors(`
verb: $bus().plate()
pad: $sine('c4').amp($motionFollower(verb))
`),
        ).toHaveLength(1);
    });

    test('ranged chain results and concat keep a bus chain a bus', () => {
        expect(
            labelErrors(`
verb: $bus().reverb()
fold: $bus().fold(2).lpf('c5')
wide: $bus().concat($sine('c3'))
lead: $saw('c3').track({ sends: [verb, fold, wide] })
`),
        ).toEqual([]);
        expect(
            labelErrors(`
a: $bus()
b: $bus().reverb().track({ sends: a })
`),
        ).toHaveLength(1);
        expect(
            labelErrors(`
low: $bus().xover()._low
steep: $bus().lpf('c5')._24db.plate()
ladder: $bus().lpfLadder('c5')._12db
lead: $saw('c3').track({ sends: [low, steep, ladder] })
`),
        ).toEqual([]);
    });

    test('a send level is any signal but a track name', () => {
        expect(
            labelErrors(`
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
            labelErrors(`
verb: $bus().plate()
kick: $sine('c1')
a: $saw('c3').track({ sends: [verb, kick] })
`),
        ).toHaveLength(1);
    });

    test('a signal that only reads a bus is not a send target', () => {
        expect(
            labelErrors(`
fx: $lpf($bus(), 'c5')
lead: $saw('c3').track({ sends: fx })
`),
        ).toHaveLength(1);
        expect(
            labelErrors(`
fx: $bus().lpf('c5').range(0, 1, -5, 5)
lead: $saw('c3').track({ sends: fx })
`),
        ).toHaveLength(1);
    });

    test('a bus signal itself, and a bus track sending, are errors', () => {
        expect(
            labelErrors(`
const b = $bus()
verb: b.plate()
lead: $saw('c3').track({ sends: b })
`),
        ).toHaveLength(1);
        expect(
            labelErrors(`
a: $bus()
b: $bus().track({ sends: a })
`),
        ).toHaveLength(1);
    });

    test('a name reads before its label', () => {
        expect(
            labelErrors(`
bass: $saw('c2').amp(kick)
kick: $sine('c1')
`),
        ).toEqual([]);
    });

    test('only a bus is a send target', () => {
        expect(
            labelErrors(`
kick: $sine('c1')
lead: $saw('c3').track({ sends: kick })
`),
        ).toHaveLength(1);
    });

    test('a track has no chain methods but scope', () => {
        expect(labelErrors(`lead: $saw('c3').track().lpf('c4')`)).toHaveLength(
            1,
        );
    });

    test('a name bound to an untyped value is a signal', () => {
        expect(
            labelErrors(`
function chain(s) { return s.lpf(1) }
lead: chain($saw('c3'))
lead.lpf(2)
`),
        ).toEqual([]);
    });

    test('a bus name sends before its label', () => {
        expect(
            labelErrors(`
lead: $saw('c3').track({ sends: verb })
verb: $bus().plate()
`),
        ).toEqual([]);
    });

    test('tracks that read each other both keep their type', () => {
        expect(
            labelErrors(`
kick: $sine('c1').amp(bass.active)
bass: $saw('c2').amp(kick.active)
kick.nothing
bass.nothing
`),
        ).toHaveLength(2);
    });

    test('labels are not reported as unused', () => {
        expect(labelErrors(`lead: $saw('c3')`)).toEqual([]);
    });

    test('a group chain is a group, and sends and nesting type-check', () => {
        expect(
            labelErrors(`
verb: $bus().plate()
kick$drums: $sine('c1').track({ sends: verb })
drums$rhythm: $group().reverb().lpf('c5').track({ gain: 3, sends: [verb, 2] })
rhythm$2: $group()
pad: $sine('c4').amp($motionFollower(drums)).amp(drums.active)
`),
        ).toEqual([]);
    });

    /** The group suffix diagnostics for `patch`, as the flagged text. */
    const suffixErrors = (patch: string): string[] => {
        const view = trackLabelView(ts, patch);
        const program = programFor(view.text);
        const sourceFile = program.getSourceFile(PATCH_FILE)!;
        return groupSuffixDiagnostics(
            ts,
            bindingKinds(ts, program.getTypeChecker(), sourceFile, view),
            sourceFile,
            view,
        ).map(
            (d) =>
                `${patch.slice(d.start ?? 0, (d.start ?? 0) + (d.length ?? 0))}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`,
        );
    };

    test('a suffix naming a group is clean', () => {
        expect(
            suffixErrors(`
kick$drums: $sine('c1')
drums$rhythm: $group().reverb()
rhythm: $group()
`),
        ).toEqual([]);
    });

    test('a suffix naming a group that ends in a module with several outputs is clean', () => {
        expect(
            suffixErrors(`
kick$drums: $sine('c1')
drums$rhythm: $group().lpf('c7')
hat$rhythm: $noise()
rhythm: $group().lpfLadder('c6')._12db
`),
        ).toEqual([]);
    });

    test('a suffix naming a track that is not a group is flagged', () => {
        expect(
            suffixErrors(`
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

    test('a group the editor cannot type is left to the run', () => {
        expect(
            suffixErrors(`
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

    test('a bus track with a group suffix is flagged', () => {
        expect(
            suffixErrors(`
verb$fx: $bus().plate()
fx: $group()
`),
        ).toEqual([expect.stringMatching(/^fx: verb is a bus/)]);
    });

    test('a label named after a global is flagged on its name', () => {
        const patch = `Math: $saw('c2')\n_console$2: $sine('c3')\nlead: $saw('c3')`;
        const view = trackLabelView(ts, patch);
        const program = programFor(view.text);
        expect(
            globalNameDiagnostics(
                ts,
                (name) => globalNames(ts, program).has(name),
                program.getSourceFile(PATCH_FILE)!,
                view,
            ).map((d) =>
                patch.slice(d.start ?? 0, (d.start ?? 0) + (d.length ?? 0)),
            ),
        ).toEqual(['Math', 'console']);
    });

    test('a soloed bus track is flagged on its prefix', () => {
        const patch = `S_verb: $bus().reverb()\n_S_echo: $bus().delay(0.25).track({ gain: 2 })\n_fx: $bus()\nS_lead: $saw('c3')`;
        const view = trackLabelView(ts, patch);
        const program = programFor(view.text);
        const sourceFile = program.getSourceFile(PATCH_FILE)!;
        expect(
            busSoloDiagnostics(
                ts,
                bindingKinds(ts, program.getTypeChecker(), sourceFile, view),
                sourceFile,
                view,
            ).map((d) =>
                patch.slice(d.start ?? 0, (d.start ?? 0) + (d.length ?? 0)),
            ),
        ).toEqual(['S_', '_S_']);
    });
});
