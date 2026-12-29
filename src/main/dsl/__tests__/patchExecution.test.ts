import { type PatchGraph, validatePatchGraph } from '@modular/core';
import { describe, expect, it } from 'vitest';
import { patchTranspiler } from '../../../lsp/__tests__/tscCompiler';
import type { PatchTranspiler } from '../patchExecution';
import { execute, executed, refused } from './execution';

const paramsOf = (patch: PatchGraph, id: string) =>
    patch.modules.find((module) => module.id.startsWith(id))?.params;

describe('a patch that is refused', () => {
    it('has its text that does not parse marked', async () => {
        const source = 'bass: $saw("c2").\nlead: $sine("g4")';
        const { diagnostics, errors } = await refused(source);
        expect(errors).toEqual([]);
        expect(diagnostics.map(({ message }) => message)).toEqual([
            'This statement is unfinished',
        ]);
    });

    it.each([
        [
            'a value a track cannot play',
            ['const lfo = $hzToV(-1)', 'lead: $saw("e4").lpf(lfo)'],
            'Frequency must be positive (line 1)',
        ],
        [
            'a name nothing declares',
            ['bass: $saw("c2")', 'lead: $saw("c4").lpf(lfo)'],
            'lfo is not defined (line 2)',
        ],
        [
            'an invalid param',
            ['bass: $saw("c2").lpf(NaN)', 'lead: $sine("g4")'],
            '$lpf at line 1: parameter `cutoff` must be a finite number, got NaN',
        ],
        [
            'a function that throws',
            [
                'function bump() { throw new Error("boom") }',
                'bump()',
                'lead: $sine("g4")',
            ],
            'boom (line 1)',
        ],
        [
            'an enum that throws',
            [
                'enum Gain { Lo = 1, Hi = (() => { throw new Error("boom") })() }',
                'lead: $sine("g4")',
            ],
            'boom (line 1)',
        ],
        [
            'a namespace that throws',
            [
                'lead: $sine("g4")',
                'namespace N { export const mul = 0.5; throw new Error("boom") }',
            ],
            'boom (line 2)',
        ],
    ])('says why and at which line: %s', async (_what, lines, message) => {
        const { diagnostics, errors } = await refused(lines);
        expect(diagnostics).toEqual([]);
        expect(errors).toEqual([`DSL execution error: ${message}`]);
    });

    it.each(["type X = typeof import('y')", 'abstract interface I {}'])(
        'is one with an error in a type: %s',
        async (type) => {
            const { diagnostics } = await refused([type, 'lead: $sine(2)']);
            expect(diagnostics).not.toEqual([]);
        },
    );

    it.each([
        ['itself', 'const spin = (() => { while (true) {} })()'],
        ['in $setEndOfChainCb', '$setEndOfChainCb(() => { while (true) {} })'],
        [
            'in $v.setEndOfChainCb',
            'back: $v.osc(4)\n$v.setEndOfChainCb(() => { while (true) {} })',
        ],
    ])('is one that never finishes %s', async (_where, line) => {
        const { errors } = await refused([line, 'lead: $sine("g4")'], {
            executionTimeoutMs: 200,
        });
        expect(errors).toEqual([
            expect.stringMatching(/timed out after 0\.2s/),
        ]);
    });

    it('is one whose compiled code has an error, marked in the source', async () => {
        const marker = '__emit_error__';
        const transpiler: PatchTranspiler = {
            transpile: async (code) => {
                const start = code.indexOf(marker);
                const end = start + marker.length;
                const message = 'Unexpected token';
                return {
                    diagnostics: [{ code: 'SYNTAX', end, message, start }],
                    status: 'refused',
                };
            },
        };
        const source = `bass: $saw("d2")\nlead: $sine("${marker}")`;
        const { diagnostics } = await refused(source, {}, transpiler);
        expect(
            diagnostics.map(({ end, message, start }) => [
                message,
                source.slice(start, end),
            ]),
        ).toEqual([['Unexpected token', marker]]);
    });

    it('is one the engine cannot play, with the graph and what is wrong in it', async () => {
        const { errors, rejected } = await refused('bass: $saw("c2")', {
            validatePatch: (patch) => {
                patch.mixer!.strips[0].muteModuleId = '__vuMute_gone';
                return validatePatchGraph(patch);
            },
        });
        expect(errors).toEqual([
            expect.stringContaining("missing mute module '__vuMute_gone'"),
        ]);
        expect(rejected?.errors).toHaveLength(1);
        expect(rejected?.execution.patch.modules).not.toEqual([]);
    });

    it('is not one there was no compiler for', async () => {
        const unavailable = { reason: 'No server', status: 'unavailable' };
        const transpiler = {
            transpile: async () => unavailable,
        } as PatchTranspiler;
        expect(await execute('bass: $saw("c2")', {}, transpiler)).toEqual(
            unavailable,
        );
        expect((await executed('', {}, patchTranspiler)).status).toBe('ok');
    });
});

describe('a patch that runs', () => {
    it('runs its functions, loops, destructuring and closures in order', async () => {
        const { execution } = await executed([
            'const cfg = { cutoff: 800 }',
            'function bump() { cfg.cutoff = 1200 }',
            'bump()',
            'const [noteA, noteB] = ["c3", "g2"]',
            'let level = 2, raise = () => { level += 1 }',
            'raise()',
            'for (let i = 0; i < 2; i++) { level += 0.5 }',
            'function voice(note: string) { return $saw(note).lpf(cfg.cutoff).amp(level) }',
            'keys: voice(noteA)',
            'bass: $sine(noteB)',
        ]);
        expect(paramsOf(execution.patch, 'keys/$amp')).toMatchObject({
            factor: 4,
        });
        expect(paramsOf(execution.patch, 'keys/$lpf')).toMatchObject({
            cutoff: 1200,
        });
    });

    it('runs hoisted `var`s, enums, namespaces and functions given later', async () => {
        const { execution } = await executed([
            'const cfg = { cutoff: 800 }',
            'let bump: () => void',
            'bump = () => { cfg.cutoff = 1200 }',
            'bump()',
            'if (true) { var note = "c4"; var lfo = $sine(0.5) }',
            'enum Gain { Lo = 1, Hi = 2 }',
            'namespace N { export const mul = 0.5 }',
            'keys: $saw("c3").lpf(cfg.cutoff).amp(Gain.Hi * N.mul)',
            'lead: $saw(note).lpf(lfo.range(200, 2000))',
        ]);
        expect(paramsOf(execution.patch, 'keys/$amp')).toMatchObject({
            factor: 1,
        });
        expect(paramsOf(execution.patch, 'keys/$lpf')).toMatchObject({
            cutoff: 1200,
        });
    });

    it.each([
        ['a helper', 'function setup() { $setTempo(160) }\nsetup()'],
        ['a condition', 'const fast = true\nif (fast) $setTempo(160)'],
        ['a track', 'pad: (() => { $setTempo(160); return $saw("d2") })()'],
    ])('takes a setting made in %s', async (_where, code) => {
        const { execution } = await executed([code, 'lead: $sine("e4")']);
        expect(paramsOf(execution.patch, 'ROOT_CLOCK')).toMatchObject({
            tempo: 160,
        });
    });

    it('sends the engine one mixer strip per track, group and bus', async () => {
        const { execution } = await executed([
            'drums: $group()',
            'verb: $bus((sig) => sig)',
            '_kick$drums: $saw("c2").track({ sends: [verb, 2.5] })',
            's_lead: $sine("e4")',
        ]);
        const strip = (key: string, kind: string, rest: object = {}) => ({
            key,
            kind,
            mute: false,
            muteModuleId: `__vuMute_${key}`,
            solo: false,
            ...rest,
        });
        expect(execution.patch.mixer?.strips).toEqual([
            strip('drums', 'group'),
            strip('verb', 'bus'),
            strip('kick', 'track', { group: 'drums', mute: true }),
            strip('lead', 'track', { solo: true }),
        ]);
    });

    it.each([
        ['track', 'echo: $saw("c2").add(echo.amp(2))'],
        ['group', 'drums: $group((sig) => sig.amp(drums.level))'],
        ['bus', 'verb: $bus((sig) => sig.amp(verb.level))'],
    ])('may have a %s that reads its own tap', async (kind, reader) => {
        const { execution } = await executed([reader, '_lead: $sine("e4")']);
        expect(
            execution.patch.mixer?.strips.map((s) => [s.kind, s.mute]),
        ).toEqual([
            [kind, false],
            ['track', true],
        ]);
    });
});
