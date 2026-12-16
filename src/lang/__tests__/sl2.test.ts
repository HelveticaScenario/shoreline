import * as prettier from 'prettier/standalone';
import { describe, expect, it } from 'vitest';
import {
    buildScopes,
    dialectForPath,
    isBlockExpression,
    isTrackStatement,
    isValueBindingReference,
    isValueBindingStatement,
    lowerShoreline,
    parseShoreline,
    validateShorelineAst,
} from '../index';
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
