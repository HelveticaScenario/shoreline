import schemas from '@modular/core/schemas.json';
import { describe, expect, it } from 'vitest';
import { compilePatch } from '../../../lsp/__tests__/tscCompiler';
import { executePatchScript } from '../executor';
import { patchRefusal } from '../patchRefusal';
import { loadWav } from './runPatch';

function runSl2(source: string) {
    const result = compilePatch(source, 'sl2');
    if (result.status !== 'ok') {
        if (result.status === 'refused') {
            throw patchRefusal(source, result.diagnostics);
        }
        throw new Error(result.reason);
    }
    return executePatchScript(result.compiled, schemas, {
        loadMediaAudio: (path) => ({
            ...loadWav(`media:${path}`),
            bitDepth: 32,
        }),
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

describe('.sl2 runtime module IDs and void global calls', () => {
    it('prefixes module IDs with their top-level const, track, or void global callee name', () => {
        const res = runSl2(
            [
                '$setTempo(128)',
                '$setEndOfChainCb((s) => s.reverb(1))',
                'const lfo = $sine(2)',
                'bass: $saw("c2").add($saw("c3")).lpf(lfo.range(200, 1200))',
                'lead: $saw("c4")',
            ].join('\n'),
        );
        const ids = res.patch.modules.map((m) => m.id);
        expect(ids).toContain('lfo/$sine-1');
        expect(ids).toContain('bass/$saw-1');
        expect(ids).toContain('bass/$saw-2');
        expect(ids).toContain('bass/$lpf-1');
        expect(ids).toContain('lead/$saw-1');
        expect(ids).toContain('$setEndOfChainCb/$reverb-1');
    });

    it('rejects top-level global calls that return a non-void value at runtime', () => {
        expect(() => runSl2('$saw("c2")')).toThrow(/must return void in \.sl2/);
        expect(() => runSl2('Math.sin(1)')).toThrow(
            /must return void in \.sl2/,
        );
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
                'const makeVoice = (pitch: string) => {',
                '  const osc = $saw(pitch)',
                '  return osc.lpf("c4")',
                '}',
                'bass: {',
                '  const v = makeVoice("c2")',
                '  v.amp(0.5)',
                '}',
                'lead: makeVoice("c4")',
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
            runSl2('const buf = $buffer($saw("c2"), 1, { id: "myBuf" })'),
        ).toThrow(/explicit `id` is not allowed in \.sl2/);

        const ok = runSl2(
            [
                '$setTempo(130)',
                'const cut = $slider("Cutoff", 800, 100, 4000)',
                'bass: $saw("c2").lpf(cut)',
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
                'const melody = $`c4 e4 g4`',
                'lead: $saw(melody)',
                'pad: $sine(melody)',
            ].join('\n'),
        );
        const cycles = res.patch.modules.filter(
            (m) => m.moduleType === '$cycle',
        );
        expect(cycles).toHaveLength(1);
        expect(cycles[0].id).toBe('melody/$cycle-1');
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
                'const base = $`c3 e3 g3`',
                'const up = base.trans("12")',
                'const chopped = base.struct("x ~ x x")',
                'lead: $saw(up)',
                'arp: $saw(chopped)',
                'inlineTrans: $saw(base.trans("-12"))',
            ].join('\n'),
        );
        const cycleIds = res.patch.modules
            .filter((m) => m.moduleType === '$cycle')
            .map((m) => m.id);
        expect(cycleIds).toContain('up/$cycle-1');
        expect(cycleIds).toContain('chopped/$cycle-1');
        expect(cycleIds).toContain('inlineTrans/$cycle-1');
        expect(cycleIds).not.toContain('base/$cycle-1');
    });

    it('removes $cycle global and .cycle() method, and exposes .groove/.velocity/.lanes on patterns', () => {
        expect(() => runSl2('lead: $saw($cycle($`c4 e4`))')).toThrow();
        expect(() => runSl2('lead: $saw($`c4 e4`.cycle())')).toThrow();

        const res = runSl2(
            [
                'const g = $groove({ timing: [0, 0.3], velocity: [1, 0.6], grid: 8 })',
                'const seq = $`c4 e4 g4 c5 g4 e4 c4 g3`.groove(g).velocity(g._velocity).lanes(3).ribbon(0, 2)',
                'melody: $sine(seq).amp($adsr(seq)).amp(seq._velocity)',
            ].join('\n'),
        );
        const cycle = res.patch.modules.find((m) => m.moduleType === '$cycle');
        expect(cycle).toBeDefined();
        expect(cycle!.id).toBe('seq/$cycle-1');
        expect(cycle!.params.lanes).toBe(3);
        expect(cycle!.params.ribbon).toEqual([0, 2]);
        expect(cycle!.params.groove).toBeDefined();
        expect(cycle!.params.velocity).toBeDefined();
    });

    it('does not leak := inline bindings outside their label, const, or void global call', () => {
        expect(() =>
            runSl2(
                'bass: $saw(seq := $`c2 e2`).amp($perc(seq))\nlead: $sine(seq)',
            ),
        ).toThrow();
        expect(() =>
            runSl2('const a = $saw(f := "c2")\nlead: $sine(f)'),
        ).toThrow();
        expect(() =>
            runSl2('$setTempo(bpm := 120)\nlead: $sine(bpm)'),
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

describe('.sl2 automatic binding cGroups', () => {
    it('places controls in their declaring const/track cGroup and allows duplicate labels across bindings', () => {
        const res = runSl2(
            [
                'const map = $drumMap({ chaos: $slider("chaos", 2, 0, 5) })',
                'kick: $tr808.kick(map._bd, { decay: $slider("decay", 3, 0, 5) })',
                'tom: $tr808.midTom(map._sd, { decay: $slider("decay", 2, 0, 5) }).amp($toggleBtn("on", true))',
                'lead: $saw("c4")',
            ].join('\n'),
        );
        expect(
            res.sliders.map(({ group, label, moduleId }) => ({
                group,
                label,
                moduleId,
            })),
        ).toEqual([
            {
                group: ['map'],
                label: 'chaos',
                moduleId: '__slider_map/chaos',
            },
            {
                group: ['kick'],
                label: 'decay',
                moduleId: '__slider_kick/decay',
            },
            { group: ['tom'], label: 'decay', moduleId: '__slider_tom/decay' },
        ]);
        expect(
            res.buttons.map(({ group, label, moduleId }) => ({
                group,
                label,
                moduleId,
            })),
        ).toEqual([
            { group: ['tom'], label: 'on', moduleId: '__button_tom/on' },
        ]);
    });

    it('nests a track binding cGroup under its parent $group track regardless of declaration order', () => {
        const res = runSl2(
            [
                'kick$drums: $tr808.kick($`x`, { decay: $slider("decay", 3, 0, 5) })',
                'conga$perc: $tr808.highConga($`x`, { decay: $slider("decay", 1, 0, 5) })',
                'perc$drums: $group((s) => s.reverb($slider("verb", 1, 0, 5)))',
                'drums: $group((s) => s.amp($slider("level", 4, 0, 5)))',
            ].join('\n'),
        );
        expect(res.sliders.map(({ group, label }) => [group, label])).toEqual([
            [['drums', 'kick'], 'decay'],
            [['drums', 'perc', 'conga'], 'decay'],
            [['drums', 'perc'], 'verb'],
            [['drums'], 'level'],
        ]);
    });

    it('lets an explicit $cGroup argument override the binding automatic cGroup', () => {
        const res = runSl2(
            [
                'const fx = $cGroup("fx")',
                'drums: $group()',
                'kick$drums: $tr808.kick($`x`, { decay: $slider("decay", 3, 0, 5), tone: $slider("tone", 2, 0, 5, fx) })',
            ].join('\n'),
        );
        expect(res.sliders.map(({ group, label }) => [group, label])).toEqual([
            [['drums', 'kick'], 'decay'],
            [['fx'], 'tone'],
        ]);
    });

    it('places controls inside top-level void global calls at root []', () => {
        const res = runSl2(
            [
                '$setMainGain($slider("main", 5, 0, 5))',
                '$setEndOfChainCb((s) => s.reverb($slider("verb", 1, 0, 5)))',
                'bass: $saw("c2")',
            ].join('\n'),
        );
        expect(res.sliders.map(({ group, label }) => [group, label])).toEqual([
            [[], 'main'],
            [[], 'verb'],
        ]);
        expect(
            res.patch.modules.some((m) => m.id === '$setEndOfChainCb/$reverb-1'),
        ).toBe(true);
    });

    it('does not add automatic binding cGroups in .sl', () => {
        const res = runSl1(
            'kick: $tr808.kick($`x`, { decay: $slider("decay", 3, 0, 5) })',
        );
        expect(res.sliders.map(({ group, label }) => [group, label])).toEqual([
            [[], 'decay'],
        ]);
    });

    it('uses lexical binding for controls created inside helper functions, $bus, $group, and $setEndOfChainCb', () => {
        const res = runSl2(
            [
                'const makeVoice = (p: string) => $saw(p).lpf($slider("cut", 800, 100, 4000))',
                'const fx = (s: Collection) => s.reverb($slider("verb", 1, 0, 5))',
                'const endFx = (s: Collection) => s.amp($slider("master", 4, 0, 5))',
                '$setEndOfChainCb(endFx)',
                'verb: $bus(fx)',
                'drums: $group((s) => s.amp($slider("drv", 2, 0, 5)))',
                'lead: makeVoice("c4").track({ sends: [verb, 2] })',
            ].join('\n'),
        );
        expect(res.sliders.map(({ group, label }) => [group, label])).toEqual([
            [['fx'], 'verb'],
            [['drums'], 'drv'],
            [['makeVoice'], 'cut'],
            [['endFx'], 'master'],
        ]);
    });

    it('validates control placement inside $setEndOfChainCb callbacks at runtime', () => {
        expect(() =>
            runSl2(
                [
                    '$setEndOfChainCb((s) => { const mk = $slider; return s.amp(mk("dyn", 4, 0, 5)) })',
                    'bass: $saw("c2")',
                ].join('\n'),
            ),
        ).toThrow(/must be created by a direct/);
    });

    it('rejects .lanes() on or before .kit(), rejects explicit id on chains, prefixes scalar/video/pianoroll IDs, and keeps .sl patterns free of .sl2 methods', () => {
        expect(() =>
            runSl2('kick: $tr808.kick($`bd`.kit().lanes(2).k.bd)'),
        ).toThrow(/lane count is fixed/);
        expect(() =>
            runSl2(
                'kick: $tr808.kick($`bd sd`.lanes(2).kit(["bd", "sd"]).k.bd)',
            ),
        ).toThrow(/lane count is fixed/);
        expect(() =>
            runSl2('bass: $saw("c2").reverb(1, { id: "myRev" })'),
        ).toThrow(/explicit `id` is not allowed in \.sl2/);

        const scalarRes = runSl2('dc: 1\nlead: $saw("c3").pianoroll()');
        expect(
            scalarRes.patch.modules.some(
                (m) => m.moduleType === '$signal' && m.id.startsWith('dc/'),
            ),
        ).toBe(true);
        expect(
            scalarRes.patch.modules.some(
                (m) =>
                    m.moduleType === '_pianoroll' && m.id.startsWith('lead/'),
            ),
        ).toBe(true);

        const vidRes = runSl2(
            ['const clip = $v.video("/clips/loop.mp4")', 'audio: clip.audio'].join(
                '\n',
            ),
        );
        expect(
            vidRes.patch.modules.some((m) => m.id.startsWith('clip/')),
        ).toBe(true);

        // .sl patterns do not expose .sl2-only .groove/.velocity/.lanes methods
        expect(() => runSl1('lead: $saw($`c4 e4`.lanes(2))')).toThrow();
    });

    it('reports line number on non-void top-level global calls and supports new on a BlockExpression', () => {
        expect(() => runSl2('$setTempo(120)\n$saw("c2")')).toThrow(
            /must return void in \.sl2.*\(line 2\)/,
        );

        const res = runSl2(
            [
                'const inst = new { const C = class { pitch = "c2" }; C }()',
                'bass: $saw(inst.pitch)',
            ].join('\n'),
        );
        expect(res.patch.modules.some((m) => m.id === 'bass/$saw-1')).toBe(
            true,
        );
    });
});
