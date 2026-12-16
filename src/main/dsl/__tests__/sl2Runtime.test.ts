import schemas from '@modular/core/schemas.json';
import { describe, expect, it } from 'vitest';
import { compilePatch } from '../../../lsp/__tests__/tscCompiler';
import { executePatchScript } from '../executor';
import { patchRefusal } from '../patchRefusal';

function runSl2(source: string) {
    const result = compilePatch(source, 'sl2');
    if (result.status !== 'ok') {
        if (result.status === 'refused') {
            throw patchRefusal(source, result.diagnostics);
        }
        throw new Error(result.reason);
    }
    return executePatchScript(result.compiled, schemas, {
        sampleRate: 48_000,
        workspaceRoot: '/workspace',
    });
}

function runSl1(source: string) {
    const result = compilePatch(source, 'sl');
    if (result.status !== 'ok') {
        if (result.status === 'refused') {
            throw patchRefusal(source, result.diagnostics);
        }
        throw new Error(result.reason);
    }
    return executePatchScript(result.compiled, schemas, {
        sampleRate: 48_000,
        workspaceRoot: '/workspace',
    });
}

describe('.sl2 runtime module IDs', () => {
    it('prefixes module IDs with their top-level binding name (~name for value bindings, name for tracks)', () => {
        const res = runSl2(
            [
                '~lfo: $sine(2)',
                'bass: $saw("c2").add($saw("c3")).lpf(~lfo.range(200, 1200))',
                'lead: $saw("c4")',
            ].join('\n'),
        );
        const ids = res.patch.modules.map((m) => m.id);
        expect(ids).toContain('~lfo/$sine-1');
        expect(ids).toContain('bass/$saw-1');
        expect(ids).toContain('bass/$saw-2');
        expect(ids).toContain('bass/$lpf-1');
        expect(ids).toContain('lead/$saw-1');
    });

    it('lets ~bass: and track bass: coexist cleanly with distinct module IDs and local vars', () => {
        const res = runSl2(
            [
                '~bass: $`c2 e2 g2`',
                'bass: {',
                '  const bass = "c4"',
                '  $saw(~bass).lpf(bass)',
                '}',
            ].join('\n'),
        );
        const ids = res.patch.modules.map((m) => m.id);
        expect(ids).toContain('~bass/$cycle-1');
        expect(ids).toContain('bass/$saw-1');
        expect(ids).toContain('bass/$lpf-1');
    });

    it('keeps sibling binding module IDs stable when editing another binding', () => {
        const before = runSl2('bass: $saw("c2")\nlead: $saw("c4")');
        const after = runSl2(
            'bass: $saw("c2").add($saw("c3"))\nlead: $saw("c4")',
        );
        const leadBefore = before.patch.modules
            .filter((m) => m.id.startsWith('lead/'))
            .map((m) => m.id);
        const leadAfter = after.patch.modules
            .filter((m) => m.id.startsWith('lead/'))
            .map((m) => m.id);
        expect(leadBefore).toEqual(['lead/$saw-1']);
        expect(leadAfter).toEqual(['lead/$saw-1']);
    });

    it('inherits active top-level binding across anonymous blocks and helper calls', () => {
        const res = runSl2(
            [
                '~makeVoice: (pitch: string) => {',
                '  const osc = $saw(pitch)',
                '  return osc.lpf("c4")',
                '}',
                'bass: {',
                '  const v = ~makeVoice("c2")',
                '  v.amp(0.5)',
                '}',
                'lead: ~makeVoice("c4")',
            ].join('\n'),
        );
        const ids = res.patch.modules.map((m) => m.id);
        expect(ids).toContain('bass/$saw-1');
        expect(ids).toContain('bass/$lpf-1');
        expect(ids).toContain('bass/$amp-1');
        expect(ids).toContain('lead/$saw-1');
        expect(ids).toContain('lead/$lpf-1');
    });

    it('rejects explicit module id on modules and $buffer in .sl2 while allowing internal controls', () => {
        expect(() => runSl2('bass: $saw("c2", { id: "mySaw" })')).toThrow(
            /explicit `id` is not allowed in \.sl2/,
        );
        expect(() =>
            runSl2('~buf: $buffer($saw("c2"), 1, { id: "myBuf" })'),
        ).toThrow(/explicit `id` is not allowed in \.sl2/);

        const ok = runSl2(
            [
                '~tempo: $setTempo(130)',
                '~cut: $slider("Cutoff", 800, 100, 4000)',
                'bass: $saw("c2").lpf(~cut)',
            ].join('\n'),
        );
        expect(ok.sliders).toHaveLength(1);
        expect(ok.patch.modules.some((m) => m.id === 'bass/$saw-1')).toBe(true);
    });
});

describe('.sl2 patterns and cycle replacement', () => {
    it('stores the declaring binding name on patterns and uses it for their $cycle ID', () => {
        const res = runSl2(
            [
                '~melody: $`c4 e4 g4`',
                'lead: $saw(~melody)',
                'pad: $sine(~melody)',
            ].join('\n'),
        );
        const cycles = res.patch.modules.filter(
            (m) => m.moduleType === '$cycle',
        );
        expect(cycles).toHaveLength(1);
        expect(cycles[0].id).toBe('~melody/$cycle-1');
        expect(res.patch.modules.some((m) => m.id === 'lead/$saw-1')).toBe(
            true,
        );
        expect(res.patch.modules.some((m) => m.id === 'pad/$sine-1')).toBe(
            true,
        );
    });

    it('captures the binding where each pattern transform (.trans, .struct, .fast, etc.) is called', () => {
        const res = runSl2(
            [
                '~base: $`c3 e3 g3`',
                '~up: ~base.trans("12")',
                '~chopped: ~base.struct("x ~ x x")',
                'lead: $saw(~up)',
                'arp: $saw(~chopped)',
                'inlineTrans: $saw(~base.trans("-12"))',
            ].join('\n'),
        );
        const cycleIds = res.patch.modules
            .filter((m) => m.moduleType === '$cycle')
            .map((m) => m.id);
        expect(cycleIds).toContain('~up/$cycle-1');
        expect(cycleIds).toContain('~chopped/$cycle-1');
        expect(cycleIds).toContain('inlineTrans/$cycle-1');
        expect(cycleIds).not.toContain('~base/$cycle-1');
    });

    it('removes $cycle global and .cycle() method, and exposes .groove/.velocity/.lanes on patterns', () => {
        expect(() => runSl2('lead: $saw($cycle($`c4 e4`))')).toThrow();
        expect(() => runSl2('lead: $saw($`c4 e4`.cycle())')).toThrow();

        const res = runSl2(
            [
                '~g: $groove({ timing: [0, 0.3], velocity: [1, 0.6], grid: 8 })',
                '~seq: $`c4 e4 g4 c5 g4 e4 c4 g3`.groove(~g).velocity(~g._velocity).lanes(3).ribbon(0, 2)',
                'melody: $sine(~seq).amp($adsr(~seq)).amp(~seq._velocity)',
            ].join('\n'),
        );
        const cycle = res.patch.modules.find((m) => m.moduleType === '$cycle');
        expect(cycle).toBeDefined();
        expect(cycle!.id).toBe('~seq/$cycle-1');
        expect(cycle!.params.lanes).toBe(3);
        expect(cycle!.params.ribbon).toEqual([0, 2]);
        expect(cycle!.params.groove).toBeDefined();
        expect(cycle!.params.velocity).toBeDefined();
    });

    it('does not leak := inline bindings outside their label expression', () => {
        expect(() =>
            runSl2(
                'bass: $saw(seq := $`c2 e2`).amp($perc(seq))\nlead: $sine(seq)',
            ),
        ).toThrow();

        const res = runSl2('bass: $saw(seq := $`c2 e2`).amp($perc(seq))');
        const cycle = res.patch.modules.find((m) => m.moduleType === '$cycle');
        expect(cycle?.id).toBe('bass/$cycle-1');
    });

    it('leaves .sl behavior completely intact', () => {
        const res = runSl1(
            [
                'const p = $`c4 e4`',
                'lead: $saw($cycle(p, { id: "myCycle" }))',
                'bass: $saw(p.cycle())',
            ].join('\n'),
        );
        const ids = res.patch.modules.map((m) => m.id);
        expect(ids).toContain('myCycle');
        expect(ids).toContain('$saw-1');
        expect(ids).toContain('$saw-2');
    });
});
