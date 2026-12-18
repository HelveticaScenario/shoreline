import * as prettier from 'prettier/standalone';
import { describe, expect, it } from 'vitest';
import {
    applyEdits,
    buildScopes,
    dialectForPath,
    extractControls,
    inlineTarget,
    isPlayedMono,
    isTrackStatement,
    lowerShoreline,
    parseShoreline,
    renameProblem,
    sl2ConstBinding,
    sl2GlobalCall,
    TakenNames,
    validateShorelineAst,
} from '../index';
import { evaluate } from '../effects/effects';
import { isSetAt } from '../effects/nameUses';
import { PatchFacts } from '../effects/patchFacts';
import { insertionOffset } from '../extract/place';
import { inlinedText, keepsMeaning } from '../inline/index';
import {
    sameProgram,
    SHORELINE_PARSER,
    SHORELINE_PRETTIER_PLUGINS,
} from '../prettierPlugin';

const parseV2 = (source: string) => parseShoreline(source, { cache: false });

const validateV2 = (source: string) => validateShorelineAst(parseV2(source));

const formatV2 = (source: string) =>
    prettier.format(source, {
        parser: SHORELINE_PARSER,
        plugins: SHORELINE_PRETTIER_PLUGINS,
        semi: false,
        singleQuote: true,
    } as Parameters<typeof prettier.format>[1]);

describe('dialectForPath', () => {
    it('routes all patch paths and URIs to .sl', () => {
        expect(dialectForPath('patch.sl')).toBe('sl');
        expect(dialectForPath('/workspace/SONG.SL')).toBe('sl');
        expect(dialectForPath('file:///workspace/song.sl.mts')).toBe('sl');
        expect(dialectForPath('file:///workspace/song.sl?v=1')).toBe('sl');
        expect(dialectForPath(undefined)).toBe('sl');
    });
});

describe('.sl2 top-level const bindings and void global calls', () => {
    it('allows top-level single-named const bindings, track labels, void global calls, type aliases, and interfaces', () => {
        const src = [
            'type Pitch = string',
            'interface VoiceOpts { cutoff: number }',
            '$setTempo(128)',
            '$setMainGain(4.5)',
            'console.log("hi")',
            'const _hidden = 42',
            'const scale: Pitch = "c3(min)"',
            'const opts: VoiceOpts = { cutoff: 800 }',
            'const melody = $`c4 e4 g4`',
            'lead: $saw(melody).lpf(opts.cutoff)',
        ].join('\n');
        const parsed = parseV2(src);
        expect(parsed.recovered).toBe(false);
        const validation = validateShorelineAst(parsed);
        expect(validation.diagnostics).toEqual([]);
        expect(validation.validTracks.map((t) => t.name.value)).toEqual([
            'lead',
        ]);
        const scopes = buildScopes(parsed.program);
        expect(sl2GlobalCall(parsed.program.body[2], scopes)?.calleeName).toBe(
            '$setTempo',
        );
        expect(sl2GlobalCall(parsed.program.body[4], scopes)?.calleeName).toBe(
            'console.log',
        );
        expect(sl2ConstBinding(parsed.program.body[5])?.name).toBe('_hidden');
        expect(sl2ConstBinding(parsed.program.body[6])?.name).toBe('scale');
    });

    it('lowers top-level const bindings and global calls properly in check and runtime modes', () => {
        const parsed = parseV2(
            [
                '$setTempo(120)',
                'console.log("ok")',
                'const x: number = 1 + 2',
                'bass: $saw(x)',
            ].join('\n'),
        );
        const check = lowerShoreline(parsed, 'check');
        expect(check.code).toContain('__sl_void($setTempo(120));');
        expect(check.code).toContain('__sl_void(console.log("ok"));');
        expect(check.code).toContain('const x: number = 1 + 2');
        expect(check.code).not.toContain('__sl_in');

        const runtime = lowerShoreline(parsed, 'runtime');
        expect(runtime.code).toContain(
            '__sl_void("$setTempo", 0, () => ($setTempo(120)));',
        );
        expect(runtime.code).toContain(
            '__sl_void("console.log", 15, () => (console.log("ok")));',
        );
        expect(runtime.code).toContain(
            'const x: number = __sl_in("x", () => (1 + 2));',
        );
        expect(runtime.code).toContain(
            'const __sl_t0 = __sl_track(0, __sl_in("bass", () => ( $saw(x))));',
        );
    });

    it('allows full top-level TypeScript/JavaScript statements including let, var, function, class, enum, control flow, destructuring, and user calls', () => {
        for (const good of [
            'let x = 1',
            'var x = 1',
            'const [a, b] = [1, 2]',
            'const { a } = { a: 1 }',
            'const a = 1, b = 2',
            'function f() { return 1 }',
            'class C {}',
            'enum E { A }',
            'namespace N {}',
            'if (true) {}',
            'while (false) {}',
            'for (let i = 0; i < 1; i++) {}',
            'switch (1) {}',
            'try {} catch {}',
            'const f = () => {}; f()',
            'const s = $saw("c2"); s.scope()',
            '42',
            '$setTempo(120).toString()',
        ]) {
            const res = validateV2(good);
            expect(res.diagnostics, good).toEqual([]);
        }
    });

    it('rejects track labels colliding with top-level const bindings', () => {
        const res = validateV2('const bass = 1\nbass: $saw("c2")');
        expect(res.diagnostics).toHaveLength(1);
        expect(res.diagnostics[0].code).toBe('SL1002');
    });

    it('never hoists := into the top-level scope from tracks, top-level consts, or top-level global calls', () => {
        const parsed = parseV2(
            [
                '$setTempo(bpm := 120)',
                'const s = $saw(f := "c2").lpf(f)',
                'bass: $saw(seq := $`c2 e2`).amp($perc(seq))',
                'lead: $sine(seq)',
            ].join('\n'),
        );
        const scopes = buildScopes(parsed.program);
        expect(scopes.root.bindings.has('bpm')).toBe(false);
        expect(scopes.root.bindings.has('f')).toBe(false);
        expect(scopes.root.bindings.has('seq')).toBe(false);

        const lowered = lowerShoreline(parsed, 'check');
        expect(lowered.code).not.toMatch(/^let (bpm|f|seq);/m);
        expect(lowered.code).toContain(
            '__sl_void((() => { let bpm; return $setTempo((bpm =',
        );
        expect(lowered.code).toContain(
            'const s = (() => { let f; return $saw((f =',
        );
        expect(lowered.code).toContain('(() => { let seq; return $saw((seq =');
    });

    it('formats const bindings, global calls, and tracks idempotently via Prettier', async () => {
        const src = [
            '$setTempo( 128 )',
            'const g = $groove({ timing: [0, 0.3], velocity: [1, 0.6], grid: 8 })',
            'const seq = $`c4 e4 g4`.groove(g).velocity(g._velocity)',
            'bass: $saw(seq).lpf(800)',
            '',
        ].join('\n');
        const once = await formatV2(src);
        expect(once).toContain('$setTempo(128)');
        expect(once).toContain(
            'const seq = $`c4 e4 g4`.groove(g).velocity(g._velocity)',
        );
        expect(once).toContain('bass: $saw(seq).lpf(800)');
        const twice = await formatV2(once);
        expect(twice).toBe(once);
        expect(sameProgram(parseV2(src), parseV2(once))).toBe(true);
    });
});

describe('.sl2 edge cases', () => {
    it('routes paths containing # or ? in filenames or folders to .sl', () => {
        expect(dialectForPath('F#m.sl')).toBe('sl');
        expect(dialectForPath('/workspace/set #1/lead.sl')).toBe('sl');
        expect(dialectForPath('file:///workspace/F#m.sl.mts')).toBe('sl');
        expect(dialectForPath('file:///workspace/F#m.sl?v=2#L10')).toBe('sl');
        expect(dialectForPath('file:///workspace/F#m.sl#L10')).toBe('sl');
    });

    it('parses arrow default object destructuring in parens, call args, and ternaries', () => {
        const src = [
            'const f = (({ a = 1 }) => a)',
            'const g = [1].map(({ a = 1 }) => a)',
            'const h = true ? ({ a = 1 }) => a : ({ b = 2 }) => b',
        ].join('\n');
        const parsed = parseV2(src);
        expect(parsed.recovered).toBe(false);
        expect(validateShorelineAst(parsed).diagnostics).toEqual([]);
    });

    it('parses inner labeled block as LabeledStatement (not TrackStatement)', () => {
        const src = [
            'const fn = () => {',
            '  outer: {',
            '    break outer',
            '  }',
            '  return 1',
            '}',
            'lead: $saw("c3")',
        ].join('\n');
        const parsed = parseV2(src);
        expect(parsed.recovered).toBe(false);
        const fnBinding = sl2ConstBinding(parsed.program.body[0]);
        if (!fnBinding) {
            throw new Error('Expected Sl2ConstBinding');
        }
        const fnBody = (
            fnBinding.init as unknown as {
                body: { body: { body?: { type: string }; type: string }[] };
            }
        ).body.body;
        expect(fnBody[0].type).toBe('LabeledStatement');
        expect(fnBody[0].body?.type).toBe('BlockStatement');
        const validation = validateShorelineAst(parsed);
        expect(validation.diagnostics).toHaveLength(1);
        expect(validation.diagnostics[0].code).toBe('SL1002');
    });

    it('tracks isPlayedMono through const bindings', () => {
        const src = ['const osc = $saw("c2")', 'lead$0m: osc'].join('\n');
        const parsed = parseV2(src);
        const scopes = buildScopes(parsed.program);
        const oscBinding = sl2ConstBinding(parsed.program.body[0]);
        if (!oscBinding) {
            throw new Error('Expected Sl2ConstBinding');
        }
        expect(isPlayedMono(oscBinding.init, scopes)).toBe(true);
    });

    it('Prettier preserves TrackStatement function/class parens and infers dialect from filepath', async () => {
        const inferred = await prettier.format(
            'const obj = { a: 1 }\nbass: obj',
            {
                filepath: 'patch.sl',
                parser: SHORELINE_PARSER,
                plugins: SHORELINE_PRETTIER_PLUGINS,
                semi: false,
                singleQuote: true,
            },
        );
        expect(inferred.trim()).toBe('const obj = { a: 1 }\nbass: obj');

        for (const src of [
            "bass: (function () { return $saw('c2') })",
            'bass: (class {})',
        ]) {
            const formatted = await formatV2(src);
            const reparsed = parseV2(formatted);
            expect(reparsed.recovered, src).toBe(false);
            expect(sameProgram(parseV2(src), reparsed), src).toBe(true);
            expect(await formatV2(formatted), src).toBe(formatted);
        }
    });

    it('parses nested destructuring defaults, for-of destructuring, generic arrow return types with =>, and regex/template defaults', () => {
        for (const src of [
            'const f = ({ x: { a = 1 } }) => a',
            'const g = ([{ a = 1 }]) => a',
            'let a = 0; [{ a = 1 }] = [{}]',
            'let b = 0; ({ x: { a: b = 1 } } = { x: {} })',
            'let c = 0; for ({ a: c = 1 } of [{}]) {}',
            'const t = ({ a = 1 }): Record<string, () => void> => ({})',
            'const r = ({ a = 1 }, b = /[)]/) => a',
            'const tpl = ({ a = 1 }, b = `${`)`}`) => a',
        ]) {
            const parsed = parseV2(src);
            expect(parsed.recovered, src).toBe(false);
            expect(validateShorelineAst(parsed).diagnostics, src).toEqual([]);
        }
    });

    it('preserves explicit $cGroup resolution under loose recovery mid-edit in .sl2', () => {
        const broken = [
            'const g = $cGroup("g")',
            'bass: $saw("c2").lpf($slider("cut", 500, 100, 5000, g),',
        ].join('\n');
        const extracted = extractControls(broken);
        expect(extracted.sliders).toHaveLength(1);
        expect(extracted.sliders[0].group).toEqual(['g']);
    });

    it('emits only a single SL1004 diagnostic on top-level TS export/import/await forms in .sl2', () => {
        for (const bad of [
            'export = 1',
            'export as namespace Foo',
            'import x = require("y")',
            'await 1',
        ]) {
            const diags = validateV2(bad).diagnostics;
            expect(diags, bad).toHaveLength(1);
        }
    });

    it('handles const bindings across effects, takenNames, renameProblem, and inlineTarget', () => {
        const effSrc = [
            'const n = 440',
            'const s = $saw("c2")',
            'const f = (x: number) => x + 1',
            'bass: $lpf(s, f(n))',
        ].join('\n');
        const effParsed = parseV2(effSrc);
        const effScopes = buildScopes(effParsed.program);
        const bindingN = effScopes.root.bindings.get('n')!;
        const bassStmt = effParsed.program.body[3];
        if (!isTrackStatement(bassStmt)) {
            throw new Error('Expected TrackStatement');
        }
        expect(isSetAt(bindingN, bassStmt.body, effScopes)).toBe(true);
        const facts = new PatchFacts(effParsed.program, effScopes);
        if (bassStmt.body.type !== 'CallExpression') {
            throw new Error('Expected CallExpression');
        }
        const [arg0, arg1] = bassStmt.body.arguments;
        if (arg1.type !== 'CallExpression') {
            throw new Error('Expected CallExpression');
        }
        expect(facts.kinds.of(arg0)).toBe('library');
        expect(facts.kinds.functionAt(arg1.callee)).not.toBeNull();
        expect(evaluate([arg1], facts).effects).not.toContain('changes');

        // takenNames follows m -> Math
        const tnSrc = 'Math: $saw("c2")\nconst m = Math\nlead: m.abs(1)';
        const tnParsed = parseV2(tnSrc);
        const mStart = tnSrc.lastIndexOf('m.abs');
        expect(
            new TakenNames(['Math'], tnParsed.program).isUsedAt({
                end: mStart + 1,
                start: mStart,
            }),
        ).toBe(true);

        // renameProblem rejects __sl_x
        const renSrc = 'const a = 1\nlead: $saw(a)';
        const renParsed = parseV2(renSrc);
        const renVal = validateShorelineAst(renParsed);
        const problem = renameProblem(
            { parsed: renParsed, validation: renVal },
            {
                edited: applyEdits(renSrc, [
                    { end: 7, start: 6, text: '__sl_x' },
                ]),
                newName: '__sl_x',
            },
        );
        expect(problem).toContain('cannot be used here');

        // inlineTarget refuses duplicate declarations
        const dupParsed = parseV2('const a = 1\nconst a = 2\nbass: a');
        const firstA = sl2ConstBinding(dupParsed.program.body[0])!.id;
        expect(inlineTarget(dupParsed, firstA)).toBeNull();
    });

    it('parses keyword track names', () => {
        const kwTrack = parseV2("type: $saw('c2')");
        expect(kwTrack.recovered).toBe(false);
        expect(validateShorelineAst(kwTrack).diagnostics).toEqual([]);
        expect(isTrackStatement(kwTrack.program.body[0])).toBe(true);
    });

    it('emits a single SL1004 on for-await, await-using, import(), and import.meta', () => {
        for (const bad of [
            'for await (const x of xs) {}',
            'await using x = y',
            'import("foo")',
            'import.meta',
        ]) {
            const diags = validateV2(bad).diagnostics;
            expect(diags, bad).toHaveLength(1);
            expect(diags[0].code, bad).toBe('SL1004');
        }
    });

    it('protects auto-grouped controls and // @collapsed directives during inline and extract', () => {
        // keepsMeaning refuses inlining a top-level const containing an auto-grouped control into another binding
        const autoSrc = [
            "const cut = $slider('cut', 800, 100, 4000)",
            "lead: $saw('c4').lpf(cut)",
        ].join('\n');
        const autoParsed = parseV2(autoSrc);
        const autoScopes = buildScopes(autoParsed.program);
        const cutId = sl2ConstBinding(autoParsed.program.body[0])!.id;
        const autoTarget = inlineTarget(autoParsed, cutId)!;
        expect(autoTarget).not.toBeNull();
        expect(
            keepsMeaning(autoParsed.program, autoTarget, autoScopes, new Set()),
        ).toBe(false);

        // inlinedText refuses inlining a top-level const with a // @collapsed directive above it
        const colSrc = [
            '// @collapsed',
            "const freq = 'c4'",
            'lead: $saw(freq)',
        ].join('\n');
        const colParsed = parseV2(colSrc);
        const colScopes = buildScopes(colParsed.program);
        const freqId = sl2ConstBinding(colParsed.program.body[0])!.id;
        const colTarget = inlineTarget(colParsed, freqId)!;
        expect(colTarget).not.toBeNull();
        expect(inlinedText(colTarget, colParsed, colScopes)).toBeNull();

        // insertionOffset keeps // @collapsed attached to the first statement
        const firstColSrc = [
            '// @collapsed',
            "kick: $tr808.kick($`x`, { decay: $slider('decay', 3, 0, 5) })",
        ].join('\n');
        const firstColParsed = parseV2(firstColSrc);
        expect(
            insertionOffset(firstColParsed, firstColParsed.program.body[0]),
        ).toBe(0);
    });
});
