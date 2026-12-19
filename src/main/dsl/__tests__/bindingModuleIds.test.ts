import schemas from '@modular/core/schemas.json';
import { describe, expect, it } from 'vitest';
import { compilePatch } from '../../../lsp/__tests__/tscCompiler';
import { executePatchScript } from '../executor';
import { patchRefusal } from '../patchRefusal';
import { loadWav } from './runPatch';

function runSlots(source: string) {
    const result = compilePatch(source);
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

describe('runtime module IDs and void global calls', () => {
    it('prefixes module IDs with their top-level const, track, or void global callee name', () => {
        const res = runSlots(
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

    it('allows bare top-level `$` calls and standard JS statements', () => {
        const bare = runSlots('$saw("c2").scope()');
        expect(bare.patch.modules.some((m) => m.moduleType === '$saw')).toBe(
            true,
        );
        expect(bare.patch.scopes.length).toBe(1);
        expect(() =>
            runSlots(
                'const cfg = { cutoff: 800 }\nObject.assign(cfg, { cutoff: 1200 })\nbass: $saw("c2").lpf(cfg.cutoff)',
            ),
        ).not.toThrow();
    });

    it('keeps sibling binding module IDs stable when editing another binding', () => {
        const before = runSlots('bass: $saw("c2")\nlead: $saw("c4")');
        const after = runSlots(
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

    it('inherits active top-level binding across nested functions and helper calls', () => {
        const res = runSlots(
            [
                'const makeVoice = (pitch: string) => {',
                '  const osc = $saw(pitch)',
                '  return osc.lpf("c4")',
                '}',
                'bass: (() => {',
                '  const v = makeVoice("c2")',
                '  return v.amp(0.5)',
                '})()',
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

    it('rejects explicit module id on modules and $buffer while allowing internal controls', () => {
        expect(() => runSlots('bass: $saw("c2", { id: "mySaw" })')).toThrow(
            /explicit `id` is not allowed/,
        );
        expect(() =>
            runSlots('const buf = $buffer($saw("c2"), 1, { id: "myBuf" })'),
        ).toThrow(/explicit `id` is not allowed/);

        const ok = runSlots(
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

describe('patterns and cycle replacement', () => {
    it('materializes pure-blueprint patterns per consuming slot and memoizes within a slot', () => {
        const res = runSlots(
            [
                'const melody = $`c4 e4 g4`',
                'lead: $saw(melody).amp($perc(melody))',
                'pad: $sine(melody)',
            ].join('\n'),
        );
        const cycleIds = res.patch.modules
            .filter((m) => m.moduleType === '$cycle')
            .map((m) => m.id)
            .sort();
        expect(cycleIds).toEqual(['lead/$cycle-1', 'pad/$cycle-1']);
        expect(res.patch.modules.some((m) => m.id === 'lead/$saw-1')).toBe(
            true,
        );
        expect(res.patch.modules.some((m) => m.id === 'pad/$sine-1')).toBe(
            true,
        );
    });

    it('materializes transformed const patterns inside their consuming slot', () => {
        const res = runSlots(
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
            .map((m) => m.id)
            .sort();
        expect(cycleIds).toEqual([
            'arp/$cycle-1',
            'inlineTrans/$cycle-1',
            'lead/$cycle-1',
        ]);
    });

    it('supports $cycle global and .cycle() method alongside .groove/.velocity/.lanes on patterns', () => {
        const res = runSlots(
            [
                'const g = $groove({ timing: [0, 0.3], velocity: [1, 0.6], grid: 8 })',
                'const seq = $`c4 e4 g4 c5 g4 e4 c4 g3`.groove(g).velocity(g._velocity).lanes(3).ribbon(0, 2)',
                'melody: $sine(seq).amp($adsr(seq)).amp(seq._velocity)',
                'explicit: $saw($cycle($`c3 e3`, { ribbon: [0, 2], lanes: 2 }))',
                'chained: $saw($`c4 g4`.groove(0).cycle({ ribbon: [1, 2] }))',
                'drums: $tr808.kick($`bd sd`.kit().cycle({ groove: 0 }).k.bd)',
            ].join('\n'),
        );
        const byId = new Map(
            res.patch.modules
                .filter((m) => m.moduleType === '$cycle')
                .map((m) => [m.id, m]),
        );
        expect([...byId.keys()].sort()).toEqual([
            'chained/$cycle-1',
            'drums/$cycle-1',
            'explicit/$cycle-1',
            'melody/$cycle-1',
        ]);

        const melodyCycle = byId.get('melody/$cycle-1')!;
        expect(melodyCycle.params.lanes).toBe(3);
        expect(melodyCycle.params.ribbon).toEqual([0, 2]);
        expect(melodyCycle.params.groove).toBeDefined();
        expect(melodyCycle.params.velocity).toBeDefined();

        const explicitCycle = byId.get('explicit/$cycle-1')!;
        expect(explicitCycle.params.lanes).toBe(2);
        expect(explicitCycle.params.ribbon).toEqual([0, 2]);

        const chainedCycle = byId.get('chained/$cycle-1')!;
        expect(chainedCycle.params.groove).toBeDefined();
        expect(chainedCycle.params.ribbon).toEqual([1, 2]);

        const drumsCycle = byId.get('drums/$cycle-1')!;
        expect(drumsCycle.params.groove).toBeDefined();
    });

    it('lets .cycle() / $cycle config override pattern settings and rejects explicit id', () => {
        const res = runSlots(
            [
                'const g = $groove({ timing: [0, 0.3], grid: 8 })',
                'rib: $saw($`c4 e4 g4`.ribbon(0, 1).cycle({ ribbon: [1, 2] }))',
                'grv: $saw($`c4 e4`.groove(g).cycle({ groove: 0 }))',
            ].join('\n'),
        );
        const byId = new Map(
            res.patch.modules
                .filter((m) => m.moduleType === '$cycle')
                .map((m) => [m.id, m]),
        );
        expect(byId.get('rib/$cycle-1')!.params.ribbon).toEqual([1, 2]);
        expect(byId.get('grv/$cycle-1')!.params.groove).toBe(0);

        expect(() =>
            runSlots('lead: $saw($cycle($`c4`, { id: "myCycle" }))'),
        ).toThrow(/explicit `id` is not allowed/);
        expect(() =>
            runSlots('lead: $saw($`c4`.cycle({ id: "myCycle" }))'),
        ).toThrow(/explicit `id` is not allowed/);
    });

    it('does not leak := inline bindings outside their label, const, or void global call', () => {
        expect(() =>
            runSlots(
                'bass: $saw(seq := $`c2 e2`).amp($perc(seq))\nlead: $sine(seq)',
            ),
        ).toThrow();
        expect(() =>
            runSlots('const a = $saw(f := "c2")\nlead: $sine(f)'),
        ).toThrow();
        expect(() =>
            runSlots('$setTempo(bpm := 120)\nlead: $sine(bpm)'),
        ).toThrow();

        const res = runSlots('bass: $saw(seq := $`c2 e2`).amp($perc(seq))');
        const cycle = res.patch.modules.find((m) => m.moduleType === '$cycle');
        expect(cycle?.id).toBe('bass/$cycle-1');
    });
});

describe('automatic binding cGroups', () => {
    it('places controls in their declaring const/track cGroup and allows duplicate labels across bindings', () => {
        const res = runSlots(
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
        const res = runSlots(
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
        const res = runSlots(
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
        const res = runSlots(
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
            res.patch.modules.some(
                (m) => m.id === '$setEndOfChainCb/$reverb-1',
            ),
        ).toBe(true);
    });

    it('uses lexical binding for controls created inside helper functions, $bus, $group, and $setEndOfChainCb', () => {
        const res = runSlots(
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
            runSlots(
                [
                    '$setEndOfChainCb((s) => { const mk = $slider; return s.amp(mk("dyn", 4, 0, 5)) })',
                    'bass: $saw("c2")',
                ].join('\n'),
            ),
        ).toThrow(/must be created by a direct/);
    });

    it('rejects .lanes() on or before .kit(), rejects explicit id on chains, and prefixes scalar/video/pianoroll IDs', () => {
        expect(() =>
            runSlots('kick: $tr808.kick($`bd`.kit().lanes(2).k.bd)'),
        ).toThrow(/lane count is fixed/);
        expect(() =>
            runSlots(
                'kick: $tr808.kick($`bd sd`.lanes(2).kit(["bd", "sd"]).k.bd)',
            ),
        ).toThrow(/lane count is fixed/);
        expect(() =>
            runSlots('bass: $saw("c2").reverb(1, { id: "myRev" })'),
        ).toThrow(/explicit `id` is not allowed/);

        const scalarRes = runSlots('dc: 1\nlead: $saw("c3").pianoroll()');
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

        const vidRes = runSlots(
            [
                'const clip = $v.video("/clips/loop.mp4")',
                'audio: clip.audio',
            ].join('\n'),
        );
        expect(vidRes.patch.modules.some((m) => m.id.startsWith('clip/'))).toBe(
            true,
        );
    });

    it('allows non-void top-level global calls alongside settings', () => {
        const res = runSlots('$setTempo(120)\n$saw("c2")');
        expect(res.patch.modules.map((m) => m.id)).toContain('$saw/$saw-1');
    });
});
