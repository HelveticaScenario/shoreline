import * as prettier from 'prettier/standalone';
import { describe, expect, it } from 'vitest';
import {
    applyEdits,
    buildScopes,
    constantPlace,
    dialectForPath,
    extractControls,
    GENERATED_NAMES,
    inlineTarget,
    isBlockExpression,
    isPlayedMono,
    isTrackStatement,
    isValueBindingReference,
    isValueBindingStatement,
    lowerShoreline,
    namesIn,
    parseShoreline,
    renameProblem,
    TakenNames,
    validateShorelineAst,
    valuesAt,
} from '../index';
import { evaluate } from '../effects/effects';
import { isSetAt } from '../effects/nameUses';
import { PatchFacts } from '../effects/patchFacts';
import {
    sameProgram,
    SHORELINE_PARSER,
    SHORELINE_PRETTIER_PLUGINS,
} from '../prettierPlugin';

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
    it('detects .sl2 and Monaco .sl2.mts URIs', () => {
        expect(dialectForPath('patch.sl2')).toBe('sl2');
        expect(dialectForPath('/workspace/SONG.SL2')).toBe('sl2');
        expect(dialectForPath('file:///workspace/song.sl2.mts')).toBe('sl2');
        expect(dialectForPath('file:///workspace/song.sl2?v=1')).toBe('sl2');
        expect(dialectForPath('patch.sl')).toBe('sl');
        expect(dialectForPath('file:///workspace/song.sl.mts')).toBe('sl');
        expect(dialectForPath(undefined)).toBe('sl');
    });
});

describe('.sl2 ~ value label bindings and ~name namespace', () => {
    it('parses and validates ~name: bindings and ~name references with any valid identifier', () => {
        const src = [
            '~tempo: $setTempo(128)',
            '~_: $setMainGain(4.5)',
            '~_hidden: 42',
            '~S_scale: "c3(min)"',
            '~$custom: 100',
            '~melody: $`c4 e4 g4`',
            'lead: $saw(~melody).lpf(~$custom)',
        ].join('\n');
        const parsed = parseV2(src);
        expect(parsed.recovered).toBe(false);
        const validation = validateShorelineAst(parsed);
        expect(validation.diagnostics).toEqual([]);
        expect(validation.validValueBindings.map((b) => b.name.value)).toEqual([
            'tempo',
            '_',
            '_hidden',
            'S_scale',
            '$custom',
            'melody',
        ]);
        expect(validation.validTracks.map((t) => t.name.value)).toEqual([
            'lead',
        ]);
    });

    it('parses ~name as a primary expression so member access, calls, indexing, and operators bind tightly', () => {
        const src = [
            '~g: $groove({ timing: [0, 0.3], velocity: [1, 0.6], grid: 8 })',
            '~seq: $`c4 e4 g4`.groove(~g).velocity(~g._velocity)',
            '~fn: (x: number) => x + 1',
            '~arr: [1, 2, 3]',
            '~res: ~fn(~arr[0]) + ~arr[1] ** 2',
            '~bitwise: ~0 + ~(1 + 2) + ~ 3 + ~~arr[0]',
            'melody: $sine(~seq).amp($adsr(~seq)).amp(~seq._velocity)',
        ].join('\n');
        const parsed = parseV2(src);
        expect(parsed.recovered).toBe(false);
        expect(validateShorelineAst(parsed).diagnostics).toEqual([]);

        const seqStmt = parsed.program.body[1];
        expect(isValueBindingStatement(seqStmt)).toBe(true);
        // ~g._velocity is MemberExpression(ValueBindingReference('g'), _velocity), NOT UnaryExpression('~', ...)
        const velocityCall = (
            seqStmt as Extract<typeof seqStmt, { body: unknown }>
        ).body as { arguments: { type: string; object?: unknown }[] };
        expect(velocityCall.arguments[0].type).toBe('MemberExpression');
        expect(isValueBindingReference(velocityCall.arguments[0].object)).toBe(
            true,
        );
    });

    it('keeps ~name in its own namespace separate from tracks and expression variables', () => {
        const src = [
            '~bass: $`c2 e2 g2`',
            'bass: {',
            '  const bass = 400',
            '  $saw(~bass).lpf(bass)',
            '}',
            'lead: $saw(g := $`c4 e4`).amp($perc(g))',
            '~g: 0.5',
            'sub: $sine("c1").amp(~g)',
        ].join('\n');
        const parsed = parseV2(src);
        expect(parsed.recovered).toBe(false);
        expect(validateShorelineAst(parsed).diagnostics).toEqual([]);

        const scopes = buildScopes(parsed.program);
        expect(scopes.root.bindings.get('~bass')?.kind).toBe('const');
        expect(scopes.root.bindings.get('bass')?.kind).toBe('track');
        expect(scopes.root.bindings.get('~g')?.kind).toBe('const');
    });

    it('rejects duplicate ~name: declarations', () => {
        expect(
            validateV2('~a: 1\n~a: 2').diagnostics.map((d) => d.message),
        ).toEqual(['`~a`: ~a is already declared']);
    });

    it('rejects reserved keywords and __sl_ names in ~ bindings', () => {
        const kw = validateV2('~const: 1');
        expect(kw.diagnostics).toHaveLength(1);
        expect(kw.diagnostics[0].message).toContain('reserved word');

        const gen = validateV2('~__sl_x: 1');
        expect(gen.diagnostics).toHaveLength(1);
        expect(gen.diagnostics[0].code).toBe('SL1006');
    });

    it('rejects ~ bindings inside blocks (top-level only)', () => {
        const res = validateV2('~x: {\n  ~inner: 1\n  ~inner\n}');
        expect(
            res.diagnostics.some((d) => d.message.includes('top level')),
        ).toBe(true);
    });

    it('lowers ~name: and ~name references to __sl_v_<name> in check and runtime modes', () => {
        const parsed = parseV2('~x: 1 + 2\nbass: $saw(~x)');
        const check = lowerShoreline(parsed, 'check');
        expect(check.code).toContain('const __sl_v_x = 1 + 2;');
        expect(check.code).toContain('$saw(__sl_v_x)');
        expect(check.code).not.toContain('__sl_in');

        const runtime = lowerShoreline(parsed, 'runtime');
        expect(runtime.code).toContain(
            'const __sl_v_x = __sl_in("~x", () => ( 1 + 2));',
        );
        expect(runtime.code).toContain(
            'const __sl_t0 = __sl_track(0, __sl_in("bass", () => ( $saw(__sl_v_x))));',
        );
    });
});

describe('.sl2 top-level structure and scoping rules', () => {
    it('rejects any non-label top-level statement', () => {
        for (const bad of [
            'const x = 1',
            'let x = 1',
            'function f() { return 1 }',
            'type Foo = number',
            'interface Bar { a: number }',
            '$setTempo(120)',
            'if (true) {}',
        ]) {
            const res = validateV2(bad);
            expect(res.diagnostics.length, bad).toBeGreaterThan(0);
            expect(res.diagnostics[0].code, bad).toBe('SL1004');
        }
    });

    it('never hoists := into the top-level scope', () => {
        const parsed = parseV2(
            'bass: $saw(seq := $`c2 e2`).amp($perc(seq))\nlead: $sine(seq)',
        );
        const scopes = buildScopes(parsed.program);
        expect(scopes.root.bindings.has('seq')).toBe(false);

        const lowered = lowerShoreline(parsed, 'check');
        expect(lowered.code).not.toMatch(/^let seq;/m);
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
                '~empty: {}',
                '~obj: { a: 1, b: 2 }',
                '~propRef: { obj: ~obj }',
                '~spread: { ...~obj, c: 3 }',
                '~block1: { const x = 1; x + 2 }',
                '~block2: { $saw("c2") }',
                '~blockRef: { ~obj }',
                '~blockObjReturn: { const g = 4.5; { gain: g } }',
                '~objWithBlock: { gain: { const g = 4.5; g } }',
                'bass: { const s = $saw("c2"); s.lpf(800) }.track({ gain: 4.5 })',
            ].join('\n'),
        );
        expect(parsed.recovered).toBe(false);
        expect(validateShorelineAst(parsed).diagnostics).toEqual([]);

        const bodyOf = (name: string) => {
            const stmt = parsed.program.body.find(
                (s) => isValueBindingStatement(s) && s.name.value === name,
            );
            if (!stmt || !isValueBindingStatement(stmt)) {
                throw new Error(`Missing value binding ${name}`);
            }
            return stmt.body;
        };
        expect(bodyOf('empty').type).toBe('ObjectExpression');
        expect(bodyOf('obj').type).toBe('ObjectExpression');
        expect(bodyOf('propRef').type).toBe('ObjectExpression');
        expect(bodyOf('spread').type).toBe('ObjectExpression');
        expect(isBlockExpression(bodyOf('block1'))).toBe(true);
        expect(isBlockExpression(bodyOf('block2'))).toBe(true);
        expect(isBlockExpression(bodyOf('blockRef'))).toBe(true);
        expect(isBlockExpression(bodyOf('blockObjReturn'))).toBe(true);
        expect(bodyOf('objWithBlock').type).toBe('ObjectExpression');

        const bass = parsed.program.body.find(
            (s) => isTrackStatement(s) && s.name.value === 'bass',
        );
        expect(bass).toBeDefined();
    });

    it('allows non-expression last statement (returns undefined) and disallows return', () => {
        expect(validateV2('~u: { const x = 1; }').diagnostics).toEqual([]);
        const lowered = lowerShoreline(
            parseV2('~u: { const x = 1; }'),
            'check',
        );
        expect(lowered.code).toContain(
            'const __sl_v_u = (() => { const x = 1; })();',
        );

        const retErr = validateV2('~bad: { const x = 1; return x }');
        expect(retErr.diagnostics).toHaveLength(1);
        expect(retErr.diagnostics[0].message).toContain('return');

        // return inside a function nested inside a block expression IS allowed
        expect(
            validateV2('~ok: { const f = () => { return 1 }; f() }')
                .diagnostics,
        ).toEqual([]);

        // arrow function block body keeps standard JS return semantics
        expect(
            validateV2('~fn: (x: number) => { const y = x + 1; return y }')
                .diagnostics,
        ).toEqual([]);
    });

    it('formats .sl2 value bindings, ~name refs, and block expressions idempotently via Prettier', async () => {
        const src = [
            '~g:   $groove({ timing: [0, 0.3], velocity: [1, 0.6], grid: 8 })',
            '~seq:   $`c4 e4 g4`.groove(~g).velocity(~g._velocity)',
            'bass: { const s = $saw(~seq); s.lpf(800) }',
            '',
        ].join('\n');
        const once = await formatV2(src);
        expect(once).toContain(
            '~seq: $`c4 e4 g4`.groove(~g).velocity(~g._velocity)',
        );
        expect(once).toContain('bass: {');
        expect(once).toContain('const s = $saw(~seq)');
        const twice = await formatV2(once);
        expect(twice).toBe(once);
        expect(sameProgram(parseV2(src), parseV2(once))).toBe(true);
    });
});

describe('.sl2 edge cases and review regressions', () => {
    it('detects .sl2 paths containing # or ? in filenames or folders', () => {
        expect(dialectForPath('F#m.sl2')).toBe('sl2');
        expect(dialectForPath('/workspace/set #1/lead.sl2')).toBe('sl2');
        expect(dialectForPath('file:///workspace/F#m.sl2.mts')).toBe('sl2');
        expect(dialectForPath('file:///workspace/F#m.sl2?v=2#L10')).toBe('sl2');
        expect(dialectForPath('file:///workspace/F#m.sl2#L10')).toBe('sl2');
        expect(dialectForPath('file:///workspace/foo.sl?ref=bar.sl2')).toBe(
            'sl',
        );
        expect(dialectForPath('F#m.sl')).toBe('sl');
    });

    it('rejects -~x ** 2 unary-before-exponentiation and ~unicode-escape keyword bypasses', () => {
        const expParsed = parseV2('~x: 2\n~bad: -~x ** 2');
        expect(expParsed.recovered).toBe(true);

        const kwEsc = validateV2('~l\\u0065t: 1');
        expect(kwEsc.diagnostics.length).toBeGreaterThan(0);
    });

    it('parses arrow default object destructuring in parens, call args, and ternaries', () => {
        const src = [
            '~f: (({ a = 1 }) => a)',
            '~g: [1].map(({ a = 1 }) => a)',
            '~h: true ? ({ a = 1 }) => a : ({ b = 2 }) => b',
        ].join('\n');
        const parsed = parseV2(src);
        expect(parsed.recovered).toBe(false);
        expect(validateShorelineAst(parsed).diagnostics).toEqual([]);
    });

    it('parses inner labeled block as LabeledStatement (not TrackStatement/BlockExpression) while allowing top-level track blocks', () => {
        const src = [
            '~fn: () => {',
            '  outer: {',
            '    break outer',
            '  }',
            '  return 1',
            '}',
            'lead: { $saw("c3") }',
        ].join('\n');
        const parsed = parseV2(src);
        expect(parsed.recovered).toBe(false);
        const fnBinding = parsed.program.body[0];
        if (!isValueBindingStatement(fnBinding)) {
            throw new Error('Expected ValueBindingStatement');
        }
        const fnBody = (
            fnBinding.body as {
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
        const y = validateV2('~gen: function* () { ({ yield 1 }) }');
        expect(
            y.diagnostics.some((d) =>
                d.message.includes('`yield` is not allowed'),
            ),
        ).toBe(true);

        const brk = validateV2(
            '~fn: () => { while (true) { const v = { break }; void v } }',
        );
        expect(
            brk.diagnostics.some((d) =>
                d.message.includes('`break` cannot jump out'),
            ),
        ).toBe(true);

        const cont = validateV2(
            '~fn: () => { while (true) { const v = { continue }; void v } }',
        );
        expect(
            cont.diagnostics.some((d) =>
                d.message.includes('`continue` cannot jump out'),
            ),
        ).toBe(true);

        // break inside a loop inside a BlockExpression is valid
        expect(
            validateV2('~ok: { let n = 0; while (n < 3) { n++; break }; n }')
                .diagnostics,
        ).toEqual([]);
    });

    it('guards non-final nested BlockExpression statements against ASI call merging', () => {
        const parsed = parseV2('~x: {\n  { 1 }\n  { 2 }\n  3\n}');
        expect(parsed.recovered).toBe(false);
        const lowered = lowerShoreline(parsed, 'check');
        expect(lowered.code).toContain(';(() => { return 2 })()');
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

    it('lowers ~seq. and incomplete ~name: in broken-text recovery without top-level := hoisting', () => {
        const brokenDot = parseV2('~seq: $`c4 e4`\nlead: ~seq.');
        expect(brokenDot.recovered).toBe(true);
        const loweredDot = lowerShoreline(brokenDot, 'check');
        expect(loweredDot.code).toContain('__sl_v_seq.');

        const brokenBind = parseV2('~a: 1\n~b: ~a.');
        expect(brokenBind.recovered).toBe(true);
        const loweredBind = lowerShoreline(brokenBind, 'check');
        expect(loweredBind.code).toContain('const __sl_v_b =');
        expect(loweredBind.code).toContain('__sl_v_a.');
    });

    it('tracks isPlayedMono through ~value bindings and BlockExpressions', () => {
        const src = [
            '~osc: $saw("c2")',
            '~wrapped: { const x = ~osc; x }',
            'lead$0m: ~wrapped',
        ].join('\n');
        const parsed = parseV2(src);
        const scopes = buildScopes(parsed.program);
        const oscBinding = parsed.program.body[0];
        if (!isValueBindingStatement(oscBinding)) {
            throw new Error('Expected ValueBindingStatement');
        }
        expect(isPlayedMono(oscBinding.body, scopes)).toBe(true);
    });

    it('matches non-ASCII generated ~ binding names completely', () => {
        const matches = '__sl_v_café + __sl_v_über'.match(GENERATED_NAMES);
        expect(matches).toEqual(['__sl_v_café', '__sl_v_über']);
    });

    it('Prettier infers sl2 from filepath, keeps ~obj: { a: 1 } unparenthesized, and parenthesizes arrow/statement BlockExpressions', async () => {
        const inferred = await prettier.format('~obj: { a: 1 }\nbass: ~obj', {
            filepath: 'patch.sl2',
            parser: SHORELINE_PARSER,
            plugins: SHORELINE_PRETTIER_PLUGINS,
            semi: false,
            singleQuote: true,
        });
        expect(inferred.trim()).toBe('~obj: { a: 1 }\nbass: ~obj');

        const arrowSrc = [
            '~f: () => ({ const a = 1; a })',
            '~g: () => ({ const a = 1; a }).amp(0.5)',
            '~h: () => { ({ const a = 1; a }).amp(0.5) }',
        ].join('\n');
        const formatted = await formatV2(arrowSrc);
        expect(formatted).toMatch(/\(\) =>\s*\(\{/);
        const reparsed = parseV2(formatted);
        expect(reparsed.recovered).toBe(false);
        expect(validateShorelineAst(reparsed).diagnostics).toEqual([]);
        expect(await formatV2(formatted)).toBe(formatted);
    });

    it('Prettier preserves bitwise NOT (~ a, ~(a), ~ a.b, ~ ~ a, ~ undefined), TrackStatement function/class parens, and ASI leading ; on BlockExpression under semi: false', async () => {
        for (const src of [
            '~x: { const a = 5; ~ a }',
            '~x: { const a = 5; ~(a) }',
            '~x: { const a = { b: 1 }; ~ a.b }',
            '~x: { const a = 5; ~ ~ a }',
            '~x: { ~ undefined }',
            '~fn: () => {\n  const a = foo\n  ;({ const y = 1; y })\n}',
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
            '~f: ({ x: { a = 1 } }) => a',
            '~g: ([{ a = 1 }]) => a',
            '~h: { let a = 0; [{ a = 1 }] = [{}]; a }',
            '~i: { let a = 0; ({ x: { a = 1 } } = { x: {} }); a }',
            '~k: { let a = 0; for ({ a = 1 } of [{}]) {} a }',
            '~t: ({ a = 1 }): Record<string, () => void> => ({})',
            '~r: ({ a = 1 }, b = /[)]/) => a',
            '~tpl: ({ a = 1 }, b = `${`)`}`) => a',
            '~j: { let a = 0; const fn = (x = { a = 1 }) => x; fn() }',
            '~arr: { k: [{ a = 1 }] }',
        ]) {
            const parsed = parseV2(src);
            expect(parsed.recovered, src).toBe(false);
            expect(validateShorelineAst(parsed).diagnostics, src).toEqual([]);
        }
    });

    it('parenthesizes non-final ObjectExpression statements inside BlockExpression when lowering', () => {
        const parsed1 = parseV2('~x: {\n  { a: 1, b: 2 }\n  3\n}');
        expect(parsed1.recovered).toBe(false);
        expect(lowerShoreline(parsed1, 'check').code).toContain(
            '({ a: 1, b: 2 })',
        );

        const parsed2 = parseV2('~x: {\n  const y = 1\n  { a: 1 }.a\n  y\n}');
        expect(parsed2.recovered).toBe(false);
        expect(lowerShoreline(parsed2, 'check').code).toContain(
            ';({ a: 1 }.a)',
        );
    });

    it('preserves ~name ValueBindingReference in looseRecovery mid-edit and skips comments before :', () => {
        const broken = [
            '~g /* comment */ : $cGroup("g")',
            'bass: $saw("c2").lpf($slider("cut", 500, 100, 5000, ~g),',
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

    it('handles ~name bindings across effects, takenNames, renameProblem, inlineTarget, constantPlace, and namesIn', () => {
        // effects: isSetAt, ValueKinds, functionAt, pure ~f call
        const effSrc = [
            '~n: 440',
            '~s: $saw("c2")',
            '~f: (x: number) => x + 1',
            'bass: $lpf(~s, ~f(~n))',
        ].join('\n');
        const effParsed = parseV2(effSrc);
        const effScopes = buildScopes(effParsed.program);
        const bindingN = effScopes.root.bindings.get('~n')!;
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

        // takenNames follows ~m -> Math
        const tnSrc = 'Math: $saw("c2")\n~m: Math\nlead: ~m.abs(1)';
        const tnParsed = parseV2(tnSrc);
        const mStart = tnSrc.lastIndexOf('~m');
        expect(
            new TakenNames(['Math'], tnParsed.program).isUsedAt({
                end: mStart + 2,
                start: mStart,
            }),
        ).toBe(true);

        // renameProblem rejects ~__sl_x
        const renSrc = '~a: 1\nlead: $saw(~a)';
        const renParsed = parseV2(renSrc);
        const renVal = validateShorelineAst(renParsed);
        const problem = renameProblem(
            { parsed: renParsed, validation: renVal },
            {
                edited: applyEdits(renSrc, [
                    { end: 2, start: 0, text: '~__sl_x' },
                ]),
                newName: '~__sl_x',
            },
        );
        expect(problem).toContain('cannot be used here');

        // inlineTarget refuses duplicate ~a declarations
        const dupParsed = parseV2('~a: 1\n~a: 2\nbass: ~a');
        const firstA = dupParsed.program.body[0];
        if (!isValueBindingStatement(firstA)) {
            throw new Error('Expected ValueBindingStatement');
        }
        expect(inlineTarget(dupParsed, firstA)).toBeNull();

        // namesIn includes unresolved ValueBindingReference
        const unresParsed = parseV2('lead: $saw(~mainGain)');
        expect(namesIn(unresParsed.program).has('mainGain')).toBe(true);

        // constantPlace does not hoist loop condition out of class field BlockExpression
        const clsSrc = '~c: class C { x = { while (1 + 2) {} 0 } }';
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
});
