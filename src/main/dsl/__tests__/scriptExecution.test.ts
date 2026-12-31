/** How a patch script runs, and the words and lines it is refused with. */

import { describe, expect, test } from 'vitest';
import { argumentTexts, loadWav, runFailure, runPatch } from './runPatch';
import { execPatch, findModules, heard, liftedSignals } from './patchQueries';

describe('TypeScript syntax', () => {
    test('a patch with types runs as its JavaScript', () => {
        const patch = execPatch(
            'const level: number = 0.5\nfunction voice<T>(note: string): any {\n    return $sine(note as any)\n}\nout: voice<string>("C4").amp(level!)',
        );
        expect(findModules(patch, '$sine')).toHaveLength(1);
    });

    test('call sites keep the columns the editor shows', () => {
        const result = runPatch(
            'const x: number = 1\n  const s: any = $slider("x", 1, 0, 2)',
        );
        expect(result.sliders[0].sourceLocation).toMatchObject({
            column: 18,
            line: 2,
        });
    });

    test('syntax that is no JavaScript at all runs', () => {
        const patch = execPatch(
            [
                'enum Note { C = "c4" }',
                'namespace Freqs { export const a = 440 }',
                'import a = Freqs.a',
                'class Voice { constructor(readonly hz: string) {} }',
                'out: $sine(new Voice(Note.C).hz).scope()',
                'high: $saw(<any>$hzToV(a)).scope()',
            ].join('\n'),
        );
        expect(findModules(patch, '$sine')[0].params.freq).toBe('c4');
        // 440 Hz is three quarters of an octave above C4.
        expect(findModules(patch, '$saw')[0].params.freq).toBeCloseTo(0.75);
    });
});

describe('error handling', () => {
    test('empty source produces a valid (minimal) patch', () => {
        const patch = execPatch('');
        // Should have at least the built-in modules
        expect(patch.modules.length).toBeGreaterThan(0);
    });

    test('a module name that does not exist is refused', () => {
        expect(runFailure('out: $unknownModule("C4")')).toBe(
            'DSL execution error: $unknownModule is not defined (line 1)',
        );
    });

    test('a track that is not a signal is refused', () => {
        expect(runFailure('\nout: null')).toBe(
            'DSL execution error: track out must be a signal, got null (line 2)',
        );
    });

    test('missing required param throws with module name, line, and param name', () => {
        expect(() => execPatch('$lpf()')).toThrow(
            '$lpf at line 1: missing required parameter `input`',
        );
    });

    test('non-finite numeric param reports the module and line', () => {
        expect(() => execPatch('out: $sine(0/0)')).toThrow(
            '$sine at line 1: parameter `freq` must be a finite number',
        );
        expect(() => execPatch('\nout: $saw(Infinity)')).toThrow(
            '$saw at line 2: parameter `freq` must be a finite number',
        );
    });

    test('a module call whose error is caught leaves no module behind', () => {
        const patch = execPatch(`
            try {
                $signal('foo');
            } catch (_) {}
            out: $signal(1);
        `);
        const signals = liftedSignals(patch);
        expect(signals.map((m) => m.id)).toEqual(['out/$signal-1']);
        expect(signals[0].params.value).toBe(1);
    });

    test('a $buffer call whose error is caught leaves no module behind', () => {
        const patch = execPatch(`
            try {
                $buffer('foo', 1);
            } catch (_) {}
        `);
        expect(findModules(patch, '$buffer')).toEqual([]);
    });

    test('$buffer with a non-finite input param reports the module and line', () => {
        expect(() => execPatch('$buffer(0/0, 1)')).toThrow(
            '$buffer at line 1: parameter `input` must be a finite number',
        );
    });
});

describe('script execution environment', () => {
    test('a non-terminating script raises a timeout error instead of hanging', () => {
        expect(() => execPatch('while (true) {}')).toThrow(
            /timed out after 5s — check for infinite loops/,
        );
    }, 15_000);

    test('a run that times out leaves the places of the next one alone', () => {
        const source = "\nout: $sine('c4')";
        const places = () => [...runPatch(source).sourceLocationMap];
        const placesBefore = places();
        const textsBefore = argumentTexts(source);
        expect(textsBefore).toContain("'c4'");

        // Reading the track's value spins while its label's place is pinned.
        const spinning = 'out: new Proxy({}, { get() { while (true) {} } })';
        expect(runFailure(spinning, { executionTimeoutMs: 200 })).toMatch(
            /timed out/,
        );

        expect(places()).toEqual(placesBefore);
        expect(argumentTexts(source)).toEqual(textsBefore);
    });

    test.each([
        ["var $input = $sine('c')\nout: $input", '$sine'],
        ['var $sine = $saw\nout: $sine("c4")', '$saw'],
    ])("a top-level var is the patch's own: %j", (source, played) => {
        expect(heard(runPatch(source).patch, 'out')).toContain(played);
    });

    test('a patch runs in strict mode', () => {
        expect(() => runPatch('undeclared = 1')).toThrow(
            'undeclared is not defined (line 1)',
        );
    });

    test('a timeout spent mostly loading wavs blames the disk, not a loop', () => {
        const spinFor = (ms: number) => {
            const end = performance.now() + ms;
            while (performance.now() < end) {
                // Burn wall-clock time synchronously, like a cold-disk decode.
            }
        };
        expect(() =>
            runPatch("$wavMeta('/wavs/kick.wav')", {
                loadWav: (path: string) => {
                    spinFor(10_000);
                    return loadWav(path);
                },
            }),
        ).toThrow(/loading audio files — loaded files stay cached/);
    }, 15_000);

    test('a timeout spent mostly loading drawings blames SVG loading, not a loop', () => {
        const spinFor = (ms: number) => {
            const end = performance.now() + ms;
            while (performance.now() < end) {
                // Burn wall-clock time synchronously, like tracing a huge SVG.
            }
        };
        expect(() =>
            runPatch(
                "beam: $v.scopeXY($svg('/drawings/huge.svg', $ramp('20hz')))",
                {
                    loadDrawing: (path: string) => {
                        spinFor(10_000);
                        return { mtime: 0, path };
                    },
                },
            ),
        ).toThrow(/loading SVG drawings — loaded files stay cached/);
    }, 15_000);

    test('$svg forwards its blend flag to loadDrawing', () => {
        const calls: Array<{ path: string; blend: boolean | undefined }> = [];
        runPatch(
            [
                "beam: $v.scopeXY($svg('/drawings/a.svg', $ramp('20hz')))",
                "$svg('/drawings/b.svg', $ramp('20hz'), { blend: true })",
            ].join('\n'),
            {
                loadDrawing: (path: string, blend?: boolean) => {
                    calls.push({ blend, path });
                    return { mtime: 0, path };
                },
            },
        );
        expect(calls).toEqual([
            { blend: false, path: '/drawings/a.svg' },
            { blend: true, path: '/drawings/b.svg' },
        ]);
    });

    test('top-level return is rejected in a patch script', () => {
        expect(() =>
            execPatch('out: $sine("c")\nreturn\nout2: $saw("c")'),
        ).toThrow(/DSL execution error:.*return/i);
    });

    test('console is available inside patch scripts', () => {
        expect(() => execPatch('console.log("patch")')).not.toThrow();
    });

    test('arrays created inside the script support pipe()', () => {
        const patch = execPatch(
            'out: [440, 880].pipe((a) => $mix(a.map((f) => $sine($hzToV(f)))))',
        );
        expect(findModules(patch, '$sine').length).toBe(2);
    });

    test('a factory passed directly to array pipe() is located at the pipe call site', () => {
        // The sandbox pipe installer's own `pipe` frame must never win the
        // stack scan — the module belongs to the user's `.pipe($mix)` line.
        const result = runPatch(
            'const xs = [440, 880].map((f) => $sine($hzToV(f)));\nout: xs.pipe($mix);',
        );
        const mix = findModules(result.patch, '$mix')[0];
        expect(result.sourceLocationMap.get(mix.id)?.line).toBe(2);
    });

    test('structuredClone is available inside patch scripts', () => {
        const patch = execPatch(
            [
                'const cloned = structuredClone({ note: "c4" });',
                'out: $sine(cloned.note);',
            ].join('\n'),
        );
        const sine = findModules(patch, '$sine')[0];
        expect(sine.params.freq).toBe('c4');
    });

    test('scheduling APIs are not exposed to patch scripts', () => {
        for (const call of [
            'setTimeout(() => {}, 0)',
            'setInterval(() => {}, 0)',
            'queueMicrotask(() => {})',
            'performance.now()',
            'process.exit(0)',
        ]) {
            expect(() => execPatch(call)).toThrow(/is not defined/);
        }
    });
});

describe('error lines', () => {
    test('a syntax error names its line', () => {
        expect(() => runPatch('const a = 1;\nconst b = ;\n')).toThrow(
            /\(line 2\)$/,
        );
    });

    test('a runtime error names the line that threw', () => {
        expect(() => runPatch('const a = 1;\n\nnotDefined();\n')).toThrow(
            /notDefined is not defined \(line 3\)$/,
        );
    });

    test('a DSL function error names the line of the call', () => {
        expect(() =>
            runPatch('const a = $sine("c4");\n\nout: $sine($hzToV(0));\n'),
        ).toThrow(/Frequency must be positive.* \(line 3\)$/);
    });

    test('a message that already names its line is left as it is', () => {
        expect(() => runPatch('const a = 1;\nout: $sine("60m");\n')).toThrow(
            /^DSL execution error: \$sine at line 2: Invalid signal format$/,
        );
    });

    test.each([
        ['const a = 1;\nconst b = (', 'This statement is unfinished (line 2)'],
        [
            'const a = 1;\nfunction f() {\n  return 1;\n',
            'This statement is unfinished (line 3)',
        ],
        [
            "const s = 'abc\nconst b = 1\n",
            'Unterminated string constant (line 1)',
        ],
        ["a: 1\nconst s = 'abc\nb: 1", 'Unterminated string constant (line 2)'],
        ['/* abc\nconst b = 1\n', 'Unterminated comment'],
        ['const a = 1;\nconst s = `abc', 'Unterminated template'],
        ['const x: = 3', 'Unexpected token `=` (line 1)'],
        ["out: $sine('c'))", 'Unexpected token `)` (line 1)'],
        [
            "function voice(note: string): any {\n  return $saw(note as any)\n}\nlead: voice('c3')\nout$2: $sine('c3'))",
            'Unexpected token `)` (line 5)',
        ],
        [
            "interface V { a: number }\nout: $sine('c3'",
            'This statement is unfinished (line 2)',
        ],
        ['return := 1', '`:=` binds a name: write `name := value`. (line 1)'],
        [
            'a: $saw(1)\nseq: Pattern := $`c e`',
            '`:=` names a value inside a larger expression, not a whole track. Write `const seq: Pattern = $`c e`` to name the value, or `seq: $`c e`` for a track. (line 2)',
        ],
        [
            'let: 1',
            '`let`: let cannot name a track, since a patch cannot read it as one (line 1)',
        ],
        [
            "a: 1\nb: $'c e'",
            "Patterns use backticks: write $`c e`, or call $('c e'). (line 2)",
        ],
        [
            '$slider(name, 1, 0, 5)\nreturn',
            '$slider() label (argument 1) must be a string literal (line 1)',
        ],
    ])('%j is refused in words that name the mistake', (source, message) => {
        expect(runFailure(source)).toBe(`DSL execution error: ${message}`);
    });

    test("a message that mentions a line of its own still gets the patch's line", () => {
        expect(() =>
            runPatch('const a = 1;\n\n\n\nconst x = JSON.parse("{bad");\n'),
        ).toThrow(/\(line 1 column 2\) \(line 5\)$/);
    });

    test('an error on the first line names line 1', () => {
        expect(() => runPatch('throw new Error("boom");')).toThrow(
            /boom \(line 1\)$/,
        );
    });
});
