import * as prettier from 'prettier/standalone';
import { describe, expect, it } from 'vitest';
import {
    applyEdits,
    buildScopes,
    constantPlace,
    dialectForPath,
    extractControls,
    inlineTarget,
    isBlockExpression,
    isPlayedMono,
    isTrackStatement,
    lowerShoreline,
    migrateSlToSl2,
    needsSl2Migration,
    parseShoreline,
    renameProblem,
    sl2ConstBinding,
    sl2GlobalCall,
    TakenNames,
    validateShorelineAst,
    valuesAt,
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
import { givenName } from '../slotPath';

const parseV2 = (source: string) =>
    parseShoreline(source, { cache: false, dialect: 'sl2' });

const validateV2 = (source: string) => validateShorelineAst(parseV2(source));

const formatV2 = (source: string) =>
    prettier.format(source, {
        dialect: 'sl2',
        parser: SHORELINE_PARSER,
        plugins: SHORELINE_PRETTIER_PLUGINS,
        semi: false,
        singleQuote: true,
    } as Parameters<typeof prettier.format>[1]);

describe('dialectForPath', () => {
    it('routes all patch paths and URIs to .sl2 as the sole format', () => {
        expect(dialectForPath('patch.sl2')).toBe('sl2');
        expect(dialectForPath('/workspace/SONG.SL2')).toBe('sl2');
        expect(dialectForPath('file:///workspace/song.sl2.mts')).toBe('sl2');
        expect(dialectForPath('file:///workspace/song.sl2?v=1')).toBe('sl2');
        expect(dialectForPath('patch.sl')).toBe('sl2');
        expect(dialectForPath('file:///workspace/song.sl.mts')).toBe('sl2');
        expect(dialectForPath(undefined)).toBe('sl2');
    });

    it('detects and migrates legacy .sl patches to .sl2', () => {
        const legacy = [
            'let root = "c3"',
            'function make(p: string) { return $saw(p) }',
            'lead: make(root)',
        ].join('\n');
        expect(needsSl2Migration(legacy)).toBe(true);
        const migrated = migrateSlToSl2(legacy);
        expect(needsSl2Migration(migrated)).toBe(false);
        expect(validateV2(migrated).diagnostics).toEqual([]);
        expect(migrated).toContain('const root = "c3"');
        expect(migrated).toContain('const make = (p: string) => {');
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

    it('rejects disallowed top-level constructs including var, let, function, class, control flow, enums, namespaces, destructuring/multi const, and non-global calls', () => {
        for (const bad of [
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
            const res = validateV2(bad);
            expect(res.diagnostics.length, bad).toBeGreaterThan(0);
            expect(res.diagnostics[0].code, bad).toBe('SL1004');
        }
    });

    it('still allows var, let, destructuring const, function, class, control flow, and types inside block expressions', () => {
        const src = [
            'const res = {',
            '  type Pair = [number, number]',
            '  function add(a: number, b: number) { return a + b }',
            '  const [x, y]: Pair = [1, 2]',
            '  let total = 0',
            '  for (let i = 0; i < 3; i++) { total += add(x, y) }',
            '  total',
            '}',
            'lead: $saw(res)',
        ].join('\n');
        const parsed = parseV2(src);
        expect(parsed.recovered).toBe(false);
        expect(validateShorelineAst(parsed).diagnostics).toEqual([]);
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

    it('keeps := inside a block expression scoped to that block', () => {
        const parsed = parseV2(
            'bass: {\n  const a = $saw(seq := $`c2 e2`)\n  a.amp($perc(seq))\n}',
        );
        const scopes = buildScopes(parsed.program);
        expect(scopes.root.bindings.has('seq')).toBe(false);
        const validation = validateShorelineAst(parsed);
        expect(validation.diagnostics).toEqual([]);
        const lowered = lowerShoreline(parsed, 'check', validation);
        expect(lowered.code).toContain('(() => {\n  let seq; const a =');
    });

    it('handles := inside the final returned expression of a block expression', () => {
        const parsed = parseV2(
            'bass: {\n  $saw(seq := $`c2 e2`).amp($perc(seq))\n}',
        );
        const validation = validateShorelineAst(parsed);
        expect(validation.diagnostics).toEqual([]);
        const lowered = lowerShoreline(parsed, 'check', validation);
        expect(lowered.code).toContain('let seq; return $saw((seq =');
    });
});

describe('.sl2 anonymous block expressions', () => {
    it('disambiguates object literals from block expressions', () => {
        const parsed = parseV2(
            [
                'const empty = {}',
                'const obj = { a: 1, b: 2 }',
                'const propRef = { obj }',
                'const spread = { ...obj, c: 3 }',
                'const block1 = { const x = 1; x + 2 }',
                'const block2 = { $saw("c2") }',
                'const blockObjReturn = { const g = 4.5; { gain: g } }',
                'const objWithBlock = { gain: { const g = 4.5; g } }',
                'bass: { const s = $saw("c2"); s.lpf(800) }.track({ gain: 4.5 })',
            ].join('\n'),
        );
        expect(parsed.recovered).toBe(false);
        expect(validateShorelineAst(parsed).diagnostics).toEqual([]);

        const initOf = (name: string) => {
            for (const stmt of parsed.program.body) {
                const binding = sl2ConstBinding(stmt);
                if (binding?.name === name) {
                    return binding.init;
                }
            }
            throw new Error(`Missing const binding ${name}`);
        };
        expect(initOf('empty').type).toBe('ObjectExpression');
        expect(initOf('obj').type).toBe('ObjectExpression');
        expect(initOf('propRef').type).toBe('ObjectExpression');
        expect(initOf('spread').type).toBe('ObjectExpression');
        expect(isBlockExpression(initOf('block1'))).toBe(true);
        expect(isBlockExpression(initOf('block2'))).toBe(true);
        expect(isBlockExpression(initOf('blockObjReturn'))).toBe(true);
        expect(initOf('objWithBlock').type).toBe('ObjectExpression');

        const bass = parsed.program.body.find(
            (s) => isTrackStatement(s) && s.name.value === 'bass',
        );
        expect(bass).toBeDefined();
    });

    it('allows non-expression last statement (returns undefined) and disallows return', () => {
        expect(validateV2('const u = { const x = 1; }').diagnostics).toEqual(
            [],
        );
        const lowered = lowerShoreline(
            parseV2('const u = { const x = 1; }'),
            'check',
        );
        expect(lowered.code).toContain(
            'const u = ((() => { const x = 1; })())',
        );

        const retErr = validateV2('const bad = { const x = 1; return x }');
        expect(retErr.diagnostics).toHaveLength(1);
        expect(retErr.diagnostics[0].message).toContain('return');

        // return inside a function nested inside a block expression IS allowed
        expect(
            validateV2('const ok = { const f = () => { return 1 }; f() }')
                .diagnostics,
        ).toEqual([]);

        // arrow function block body keeps standard JS return semantics
        expect(
            validateV2('const fn = (x: number) => { const y = x + 1; return y }')
                .diagnostics,
        ).toEqual([]);
    });

    it('formats .sl2 const bindings, global calls, and block expressions idempotently via Prettier', async () => {
        const src = [
            '$setTempo( 128 )',
            'const g = $groove({ timing: [0, 0.3], velocity: [1, 0.6], grid: 8 })',
            'const seq = $`c4 e4 g4`.groove(g).velocity(g._velocity)',
            'bass: { const s = $saw(seq); s.lpf(800) }',
            '',
        ].join('\n');
        const once = await formatV2(src);
        expect(once).toContain('$setTempo(128)');
        expect(once).toContain(
            'const seq = $`c4 e4 g4`.groove(g).velocity(g._velocity)',
        );
        expect(once).toContain('bass: {');
        expect(once).toContain('const s = $saw(seq)');
        const twice = await formatV2(once);
        expect(twice).toBe(once);
        expect(sameProgram(parseV2(src), parseV2(once))).toBe(true);
    });
});

describe('.sl2 edge cases', () => {
    it('routes paths containing # or ? in filenames or folders to .sl2', () => {
        expect(dialectForPath('F#m.sl2')).toBe('sl2');
        expect(dialectForPath('/workspace/set #1/lead.sl2')).toBe('sl2');
        expect(dialectForPath('file:///workspace/F#m.sl2.mts')).toBe('sl2');
        expect(dialectForPath('file:///workspace/F#m.sl2?v=2#L10')).toBe('sl2');
        expect(dialectForPath('file:///workspace/F#m.sl2#L10')).toBe('sl2');
        expect(dialectForPath('file:///workspace/foo.sl?ref=bar.sl2')).toBe(
            'sl2',
        );
        expect(dialectForPath('F#m.sl')).toBe('sl2');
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

    it('parses inner labeled block as LabeledStatement (not TrackStatement/BlockExpression) while allowing top-level track blocks', () => {
        const src = [
            'const fn = () => {',
            '  outer: {',
            '    break outer',
            '  }',
            '  return 1',
            '}',
            'lead: { $saw("c3") }',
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

    it('rejects yield and escaping break/continue inside BlockExpression', () => {
        const y = validateV2('const gen = function* () { ({ yield 1 }) }');
        expect(
            y.diagnostics.some((d) =>
                d.message.includes('`yield` is not allowed'),
            ),
        ).toBe(true);

        const brk = validateV2(
            'const fn = () => { while (true) { const v = { break }; void v } }',
        );
        expect(
            brk.diagnostics.some((d) =>
                d.message.includes('`break` cannot jump out'),
            ),
        ).toBe(true);

        const cont = validateV2(
            'const fn = () => { while (true) { const v = { continue }; void v } }',
        );
        expect(
            cont.diagnostics.some((d) =>
                d.message.includes('`continue` cannot jump out'),
            ),
        ).toBe(true);

        // break inside a loop inside a BlockExpression is valid
        expect(
            validateV2(
                'const ok = { let n = 0; while (n < 3) { n++; break }; n }',
            ).diagnostics,
        ).toEqual([]);
    });

    it('guards non-final nested BlockExpression statements against ASI call merging', () => {
        const parsed = parseV2('const x = {\n  { 1 }\n  { 2 }\n  3\n}');
        expect(parsed.recovered).toBe(false);
        const lowered = lowerShoreline(parsed, 'check');
        expect(lowered.code).toContain(';((() => { return 2 })())');
    });

    it('lowers $bus and $group tracks returned from a BlockExpression through __sl_mixer', () => {
        const parsed = parseV2(
            'verb: {\n  const mix = (s: any) => s.reverb(3)\n  $bus(mix)\n}',
        );
        expect(parsed.recovered).toBe(false);
        const validation = validateShorelineAst(parsed);
        expect(validation.diagnostics).toEqual([]);
        const check = lowerShoreline(parsed, 'check', validation);
        expect(check.code).toContain('__sl_mixer');
    });

    it('tracks isPlayedMono through const bindings and BlockExpressions', () => {
        const src = [
            'const osc = $saw("c2")',
            'const wrapped = { const x = osc; x }',
            'lead$0m: wrapped',
        ].join('\n');
        const parsed = parseV2(src);
        const scopes = buildScopes(parsed.program);
        const oscBinding = sl2ConstBinding(parsed.program.body[0]);
        if (!oscBinding) {
            throw new Error('Expected Sl2ConstBinding');
        }
        expect(isPlayedMono(oscBinding.init, scopes)).toBe(true);
    });

    it('Prettier infers sl2 from filepath and parenthesizes arrow/statement BlockExpressions', async () => {
        const inferred = await prettier.format(
            'const obj = { a: 1 }\nbass: obj',
            {
                filepath: 'patch.sl2',
                parser: SHORELINE_PARSER,
                plugins: SHORELINE_PRETTIER_PLUGINS,
                semi: false,
                singleQuote: true,
            },
        );
        expect(inferred.trim()).toBe('const obj = { a: 1 }\nbass: obj');

        const arrowSrc = [
            'const f = () => ({ const a = 1; a })',
            'const g = () => ({ const a = 1; a }).amp(0.5)',
            'const h = () => { ({ const a = 1; a }).amp(0.5) }',
        ].join('\n');
        const formatted = await formatV2(arrowSrc);
        expect(formatted).toMatch(/\(\) =>\s*\(\{/);
        const reparsed = parseV2(formatted);
        expect(reparsed.recovered).toBe(false);
        expect(validateShorelineAst(reparsed).diagnostics).toEqual([]);
        expect(await formatV2(formatted)).toBe(formatted);
    });

    it('Prettier preserves bitwise NOT, TrackStatement function/class parens, and ASI leading ; on BlockExpression under semi: false', async () => {
        for (const src of [
            'const x = { const a = 5; ~a }',
            'const x = { const a = { b: 1 }; ~a.b }',
            'const fn = () => {\n  const a = foo\n  ;({ const y = 1; y })\n}',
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

    it('parses nested destructuring defaults, for-of destructuring, generic arrow return types with =>, regex/template defaults, and BlockExpression defaults', () => {
        for (const src of [
            'const f = ({ x: { a = 1 } }) => a',
            'const g = ([{ a = 1 }]) => a',
            'const h = { let a = 0; [{ a = 1 }] = [{}]; a }',
            'const i = { let a = 0; ({ x: { a = 1 } } = { x: {} }); a }',
            'const k = { let a = 0; for ({ a = 1 } of [{}]) {} a }',
            'const t = ({ a = 1 }): Record<string, () => void> => ({})',
            'const r = ({ a = 1 }, b = /[)]/) => a',
            'const tpl = ({ a = 1 }, b = `${`)`}`) => a',
            'const j = { let a = 0; const fn = (x = { a = 1 }) => x; fn() }',
            'const arr = { k: [{ a = 1 }] }',
        ]) {
            const parsed = parseV2(src);
            expect(parsed.recovered, src).toBe(false);
            expect(validateShorelineAst(parsed).diagnostics, src).toEqual([]);
        }
    });

    it('parenthesizes non-final ObjectExpression statements inside BlockExpression when lowering', () => {
        const parsed1 = parseV2('const x = {\n  { a: 1, b: 2 }\n  3\n}');
        expect(parsed1.recovered).toBe(false);
        expect(lowerShoreline(parsed1, 'check').code).toContain(
            '({ a: 1, b: 2 })',
        );

        const parsed2 = parseV2(
            'const x = {\n  const y = 1\n  { a: 1 }.a\n  y\n}',
        );
        expect(parsed2.recovered).toBe(false);
        expect(lowerShoreline(parsed2, 'check').code).toContain(
            ';({ a: 1 }.a)',
        );
    });

    it('preserves explicit $cGroup resolution under loose recovery mid-edit in .sl2', () => {
        const broken = [
            'const g = $cGroup("g")',
            'bass: $saw("c2").lpf($slider("cut", 500, 100, 5000, g),',
        ].join('\n');
        const extracted = extractControls(broken, 'sl2');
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

    it('handles const bindings and BlockExpressions across effects, takenNames, renameProblem, inlineTarget, and constantPlace', () => {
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

        // constantPlace does not hoist loop condition out of class field BlockExpression
        const clsSrc = 'const c = class C { x = { while (1 + 2) {} 0 } }';
        const clsParsed = parseV2(clsSrc);
        const plusAt = clsSrc.indexOf('1 + 2');
        expect(validateShorelineAst(clsParsed).diagnostics).toEqual([]);
        const [placed] = valuesAt(clsParsed, {
            end: plusAt + '1 + 2'.length,
            start: plusAt,
        });
        expect(placed).toBeDefined();
        expect(constantPlace(placed)).toBeNull();
    });

    it('lowers new BlockExpression() with PrimaryExpression precedence and parses keyword track blocks', () => {
        const newCls = parseV2('const x = new { const C = class {}; C }()');
        expect(newCls.recovered).toBe(false);
        expect(validateShorelineAst(newCls).diagnostics).toEqual([]);
        expect(lowerShoreline(newCls, 'check').code).toContain(
            'new ((() => { const C = class {}; return C })())()',
        );

        const newProp = parseV2(
            'const x = new { const m = { C: class {} }; m }.C()',
        );
        expect(newProp.recovered).toBe(false);
        expect(lowerShoreline(newProp, 'check').code).toContain(
            'new ((() => { const m = { C: class {} }; return m })()).C()',
        );

        const kwTrack = parseV2("type: { const s = $saw('c2'); s }");
        expect(kwTrack.recovered).toBe(false);
        expect(validateShorelineAst(kwTrack).diagnostics).toEqual([]);
        expect(isTrackStatement(kwTrack.program.body[0])).toBe(true);
    });

    it('rejects import x = Foo.Bar and declare const, and emits a single SL1004 on for-await, await-using, import(), and import.meta', () => {
        for (const bad of ['import x = Foo.Bar', 'declare const x = 1']) {
            const diags = validateV2(bad).diagnostics;
            expect(diags, bad).toHaveLength(1);
            expect(diags[0].code, bad).toBe('SL1004');
        }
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

    it('Prettier round-trips BlockExpression LHS, nested blocks, ASI after block statements, and trailing EmptyStatement under semi true and false', async () => {
        const formatWithSemi = (source: string, semi: boolean) =>
            prettier.format(source, {
                dialect: 'sl2',
                parser: SHORELINE_PARSER,
                plugins: SHORELINE_PRETTIER_PLUGINS,
                semi,
                singleQuote: true,
            } as Parameters<typeof prettier.format>[1]);

        for (const src of [
            'const fn = () => { ({ const o = { a: 1 }; o }).a = 2 }',
            'const fn = () => { ({ const o = { a: 1 }; o }).a++ }',
            'const fn = () => ({ const g = <T>(x: T) => x; g })<number>',
            'const x = { { const a = 1; a } }',
            'const fn = () => { if (true) {}\n({ const a = 1; a }) }',
            'const u = { const a = 1; a;; }',
            'const e = { ; }',
        ]) {
            for (const semi of [false, true]) {
                const formatted = await formatWithSemi(src, semi);
                const reparsed = parseV2(formatted);
                expect(reparsed.recovered, `${src} (semi=${semi})`).toBe(false);
                expect(
                    sameProgram(parseV2(src), reparsed),
                    `${src} (semi=${semi})`,
                ).toBe(true);
                expect(
                    await formatWithSemi(formatted, semi),
                    `${src} (semi=${semi})`,
                ).toBe(formatted);
            }
        }
        // No unnecessary leading semicolon after a block-ended statement under semi: false
        const afterIf = await formatWithSemi(
            'const fn = () => { if (true) {}\n({ const a = 1; a }) }',
            false,
        );
        expect(afterIf).not.toContain(';({');
    });

    it('unwraps BlockExpression tails in givenName and protects .sl2 auto-grouped controls and // @collapsed directives during inline and extract', () => {
        // givenName walks through BlockExpression tail
        const gnSrc = "kick: { const s = $saw('c2'); s }";
        const gnParsed = parseV2(gnSrc);
        const gnScopes = buildScopes(gnParsed.program);
        const track = gnParsed.program.body[0];
        if (!isTrackStatement(track) || !isBlockExpression(track.body)) {
            throw new Error('Expected TrackStatement with BlockExpression');
        }
        const tailStmt = track.body.body.at(-1);
        if (tailStmt?.type !== 'ExpressionStatement') {
            throw new Error('Expected tail ExpressionStatement');
        }
        expect(givenName(tailStmt.expression, gnScopes)).toBe('kick');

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
