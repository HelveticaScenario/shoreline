import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, test } from 'vitest';
import {
    DIAGNOSTIC_CODES,
    canonicalizeTrackLabel,
    constInitializerOf,
    extractCallSiteLiterals,
    isIdentifier,
    isTrackStatement,
    parseShoreline,
    parseTrackLabel,
    trackNameError,
    validateShorelineAst,
    walkAst,
    withTrackState,
} from '@shoreline/lang';

describe('@shoreline/lang purity', () => {
    test('has zero Node built-in or TypeScript 5.9 imports', () => {
        const langDir = path.resolve(import.meta.dirname, '..');
        const files = fs
            .readdirSync(langDir)
            .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
        expect(files.length).toBeGreaterThan(5);
        for (const file of files) {
            const content = fs.readFileSync(path.join(langDir, file), 'utf8');
            expect(content, `${file} imports node:*`).not.toMatch(
                /from\s+['"]node:/,
            );
            expect(content, `${file} imports typescript 5.x`).not.toMatch(
                /from\s+['"]typescript['"]/,
            );
        }
    });
});

describe('trackLabels', () => {
    test('parses valid prefixes, names, and suffixes', () => {
        expect(parseTrackLabel('kick')).toMatchObject({
            channel: 0,
            displayName: 'kick',
            group: null,
            mono: false,
            name: 'kick',
            prefixLength: 0,
            state: { mute: false, solo: false },
        });
        expect(parseTrackLabel('_bass$2')).toMatchObject({
            channel: 2,
            mono: false,
            name: 'bass',
            prefixLength: 1,
            state: { mute: true, solo: false },
        });
        expect(parseTrackLabel('S_lead$3m')).toMatchObject({
            channel: 3,
            mono: true,
            name: 'lead',
            prefixLength: 2,
            state: { mute: false, solo: true },
        });
        expect(parseTrackLabel('_S_my_drums$sc')).toMatchObject({
            displayName: 'my drums',
            group: 'sc',
            name: 'my_drums',
            prefixLength: 3,
            state: { mute: true, solo: true },
        });
    });

    test('canonicalizes prefix order', () => {
        expect(canonicalizeTrackLabel('_S_kick$2')).toBe('S__kick$2');
        expect(canonicalizeTrackLabel('s__kick')).toBe('S__kick');
        expect(canonicalizeTrackLabel('s_kick')).toBe('S_kick');
        expect(canonicalizeTrackLabel('_kick')).toBe('_kick');
        expect(withTrackState('kick$2', { mute: true, solo: true })).toBe(
            'S__kick$2',
        );
    });

    test('rejects invalid track names and out-of-range channels', () => {
        expect(trackNameError('_foo')).not.toBeNull();
        expect(trackNameError('s_foo')).not.toBeNull();
        expect(trackNameError('S_foo')).not.toBeNull();
        expect(trackNameError('yield')).not.toBeNull();
        expect(trackNameError('bass_line')).toBeNull();
        expect('error' in parseTrackLabel('a$63')).toBe(true);
        expect('error' in parseTrackLabel('a$63m')).toBe(false);
        expect('error' in parseTrackLabel('a$64m')).toBe(true);
        expect('error' in parseTrackLabel('a$_g')).toBe(true);
    });
});

describe('parseShoreline & validateShorelineAst', () => {
    test('parses worked example with tracks, typed/untyped :=, and TS syntax', () => {
        const source = [
            'const KEY = (octave?: number) => `a${octave}(dorian)`',
            '$setTempo(130)',
            'kick: $tr909.kick($`0 0 0 <0!3 [0 0]>`)',
            'bass$sc: $saw(seq := $`<0 4 9 2>`.scale(KEY(1))).amp($perc(seq))',
            'sc: $group().comp({ sidechain: kick }).track({ gain: 4.7 })',
            'verb: $bus().plate()',
            'lead: $sine(seq).track({ sends: [verb, 2] })',
        ].join('\n');

        const parsed = parseShoreline(source);
        expect(parsed.recovered).toBe(false);
        expect(parsed.diagnostics).toEqual([]);

        const validation = validateShorelineAst(parsed.program, source);
        expect(validation.diagnostics).toEqual([]);
        expect(validation.validTracks.map((t) => t.name.value)).toEqual([
            'kick',
            'bass',
            'sc',
            'verb',
            'lead',
        ]);
        expect(validation.bindings.map((b) => b.name)).toEqual(['seq']);
    });

    test('disallows top-level return (Section 7.2 #6)', () => {
        const parsed = parseShoreline('kick: $saw(1)\nreturn\nlead: $sine(2)');
        expect(parsed.recovered).toBe(true);
        expect(parsed.diagnostics[0]?.code).toBe(DIAGNOSTIC_CODES.SYNTAX);
    });

    test('detects $ single/double quoted patterns as SL1001', () => {
        const source = "kick: $tr909.kick($'0 0'.fast(2))";
        const parsed = parseShoreline(source);
        expect(parsed.recovered).toBe(false);
        const validation = validateShorelineAst(parsed.program, source);
        expect(validation.diagnostics).toHaveLength(1);
        expect(validation.diagnostics[0].code).toBe(
            DIAGNOSTIC_CODES.PATTERN_QUOTE,
        );
        expect(validation.diagnostics[0].message).toContain('`0 0`');
    });

    test('validates all track label structural errors (SL1002)', () => {
        const cases: [string, RegExp][] = [
            ['function f() { inner: $saw(1) }', /top level/],
            ['kick: const x = 1', /before a signal/],
            ['kick: 1, 2', /one expression/],
            ['kick: $saw(1)\nkick: $sine(2)', /already a track/],
            ['const kick = 1\nkick: $saw(1)', /already declared/],
            ['bass$missing: $saw(1)', /no track named missing/],
            ['a$b: $group()\nb$a: $group()', /cycle/],
        ];
        for (const [src, pattern] of cases) {
            const parsed = parseShoreline(src);
            const validation = validateShorelineAst(
                parsed.program,
                src,
                parsed.diagnostics,
            );
            expect(
                validation.diagnostics.some(
                    (d) =>
                        d.code === DIAGNOSTIC_CODES.TRACK_LABEL &&
                        pattern.test(d.message),
                ),
                `expected track diagnostic matching ${pattern} for: ${src}`,
            ).toBe(true);
        }
    });

    test('validates refused inline binding contexts (SL1003)', () => {
        const cases: [string, RegExp][] = [
            ['x.y := 1', /binds a name/],
            ['while (a := 1) {}', /loop/],
            ['for (;; a := 1) {}', /loop/],
            ['function f(p = (a := 1)) {}', /parameter's default/],
            ['class C { x = (a := 1) }', /class field/],
            [
                'async function f(x: Promise<number>) { return x ? $sine(a := await x) : 0 }',
                /await/,
            ],
        ];
        for (const [src, pattern] of cases) {
            const parsed = parseShoreline(src);
            expect(parsed.recovered, `should parse strictly: ${src}`).toBe(
                false,
            );
            const validation = validateShorelineAst(parsed.program, src);
            expect(
                validation.diagnostics.some(
                    (d) =>
                        d.code === DIAGNOSTIC_CODES.INLINE_BINDING &&
                        pattern.test(d.message),
                ),
                `expected binding diagnostic matching ${pattern} for: ${src}`,
            ).toBe(true);
        }
    });

    test('recovers partial AST via acorn-loose when mid-typing', () => {
        const source = [
            'kick: $saw($slider(1, 0, 5))',
            'broken: $sine($slider(2, 0,',
            'lead: $saw(220)',
        ].join('\n');
        const parsed = parseShoreline(source);
        expect(parsed.recovered).toBe(true);
        expect(parsed.diagnostics).toHaveLength(1);
        const tracks = parsed.program.body.filter(isTrackStatement);
        expect(tracks.map((t) => t.name.value)).toContain('kick');
        const calls = extractCallSiteLiterals(parsed.program, source);
        expect(calls.some((c) => c.callee === '$slider')).toBe(true);
    });

    test('constInitializerOf resolves const and := bindings with shadowing', () => {
        const source = [
            'const rate = 2',
            'kick: $saw(seq := $`c2 e2`).amp(rate)',
            'function f(rate: number) { return rate }',
        ].join('\n');
        const parsed = parseShoreline(source);
        const found: Record<string, string | null> = {};
        walkAst(parsed.program, (node, parent, key) => {
            if (
                isIdentifier(node) &&
                (node.name === 'rate' || node.name === 'seq') &&
                key === 'arguments'
            ) {
                const init = constInitializerOf(parsed.program, node);
                found[node.name] = init
                    ? source.slice(init.start, init.end)
                    : null;
            }
            if (
                isIdentifier(node) &&
                node.name === 'rate' &&
                parent?.type === 'ReturnStatement'
            ) {
                const init = constInitializerOf(parsed.program, node);
                found['shadowed_rate'] = init
                    ? source.slice(init.start, init.end)
                    : null;
            }
        });
        expect(found.rate).toBe('2');
        expect(found.shadowed_rate).toBeNull();
    });
});
