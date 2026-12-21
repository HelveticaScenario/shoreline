import { validatePatchGraph, type PatchGraph } from '@modular/core';
import schemas from '@modular/core/schemas.json';
import { buildPatchDocumentTree, parseShoreline } from '@shoreline/lang';
import { describe, expect, it } from 'vitest';
import { transpile } from '../../../lsp/__tests__/tscCompiler';
import { reconcilePatchBySimilarity } from '../../patchSimilarityRemap';
import {
    executeSlotSubprograms,
    type SlotSubprogramTranspiler,
} from '../slotExecutor';
import {
    assembleCommittedSource,
    assembledSlotRanges,
    SlotRegistry,
    type CommittedSlot,
} from '../slotRegistry';
import { loadWav } from './runPatch';

const SOURCE_MAP_COMMENT = /(?:^|\n)\/\/# sourceMappingURL=\S*\s*$/;
const STRICT_DIRECTIVE = /^"use strict";/;

const testTranspiler: SlotSubprogramTranspiler = {
    async transpile(loweredCode: string) {
        const output = transpile(loweredCode);
        return {
            jsCode: output.outputText
                .replace(SOURCE_MAP_COMMENT, '\n')
                .replace(STRICT_DIRECTIVE, ''),
            sourceMapText: output.sourceMapText ?? '',
            status: 'ok' as const,
        };
    },
};

function runSubprograms(
    source: string,
    registry: SlotRegistry,
    targetSlotIds?: ReadonlySet<string>,
) {
    return executeSlotSubprograms(source, schemas, registry, testTranspiler, {
        sampleRate: 48_000,
        targetSlotIds,
        validatePatch: validatePatchGraph,
    });
}

describe('slot sub-program execution & SlotRegistry', () => {
    it('refuses an update with a syntax error in any track and keeps every committed snapshot', async () => {
        const registry = new SlotRegistry();

        const first = await runSubprograms(
            ['bass: $saw("c2")', 'lead: $sine("e4")'].join('\n'),
            registry,
        );
        expect(first.status).toBe('ok');
        if (first.status !== 'ok') return;
        expect(first.diff.addedSlots).toEqual(['track:bass', 'track:lead']);
        const before = new Map(registry.snapshots);

        const second = await runSubprograms(
            ['bass: $saw("c2").', 'lead: $sine("g4")'].join('\n'),
            registry,
        );
        expect(second.status).toBe('refused');
        if (second.status !== 'refused') return;
        expect(second.errors).toEqual([]);
        expect(second.diagnostics.map((d) => d.message)).toEqual([
            'This statement is unfinished',
        ]);
        expect(registry.snapshots).toEqual(before);
    });

    it('runs a scoped update past a broken untargeted track and maps it onto editor lines', async () => {
        const registry = new SlotRegistry();
        await runSubprograms(
            ['bass: $saw("c2")', 'lead: $sine("e4")'].join('\n'),
            registry,
        );

        const scoped = await runSubprograms(
            ['bass: $saw("c2").', 'lead: $sine("g4")'].join('\n'),
            registry,
            new Set(['track:lead']),
        );
        expect(scoped.status).toBe('ok');
        if (scoped.status !== 'ok') return;
        expect(scoped.diff.updatedSlots).toEqual(['track:lead']);
        expect(scoped.diff.unchangedSlots).toEqual(['track:bass']);
        expect(registry.snapshots.get('track:bass')?.sourceText).toBe(
            'bass: $saw("c2")',
        );
        expect(validatePatchGraph(scoped.execution.patch)).toEqual([]);
        expect(
            scoped.execution.sourceLocationMap.get('lead/$sine-1')?.line,
        ).toBe(2);
        // The committed `bass` has no matching editor text to point at.
        expect(
            scoped.execution.sourceLocationMap.get('bass/$saw-1'),
        ).toBeUndefined();
        const bassSaw = scoped.execution.patch.modules.find(
            (m) => m.id === 'bass/$saw-1',
        );
        expect(
            (bassSaw?.params as Record<string, unknown>)?.__argument_spans,
        ).toBeUndefined();
    });
    it('refuses a const edit whose syntax or runtime error reaches its dependents', async () => {
        const registry = new SlotRegistry();

        const init = await runSubprograms(
            [
                'const lfo = $sine(0.5)',
                'lead: $saw("c4").lpf(lfo.range(200, 2000))',
                'bass: $saw("c2")',
            ].join('\n'),
            registry,
        );
        expect(init.status).toBe('ok');
        const before = new Map(registry.snapshots);

        const syntaxBroken = await runSubprograms(
            [
                'const lfo = $sine(',
                'lead: $saw("d4").lpf(lfo.range(200, 2000))',
                'bass: $saw("g2")',
            ].join('\n'),
            registry,
        );
        expect(syntaxBroken.status).toBe('refused');

        const runtimeBroken = await runSubprograms(
            [
                'const lfo = $hzToV(-1)',
                'lead: $saw("e4").lpf(lfo)',
                'bass: $saw("a2")',
            ].join('\n'),
            registry,
        );
        expect(runtimeBroken.status).toBe('refused');
        if (runtimeBroken.status !== 'refused') return;
        expect(runtimeBroken.errors).toEqual([
            'DSL execution error: Frequency must be positive (line 1)',
        ]);
        expect(registry.snapshots).toEqual(before);
    });
    it('refuses deleting a const a track still reads, and removes it once nothing reads it', async () => {
        const registry = new SlotRegistry();

        const init = await runSubprograms(
            [
                'const lfo = $sine(0.5)',
                'lead: $saw("c4").lpf(lfo.range(200, 2000))',
                'bass: $saw("c2")',
            ].join('\n'),
            registry,
        );
        expect(init.status).toBe('ok');

        const afterDelete = await runSubprograms(
            [
                'lead: $saw("c4").lpf(lfo.range(200, 2000))',
                'bass: $saw("g2")',
            ].join('\n'),
            registry,
        );
        expect(afterDelete.status).toBe('refused');
        if (afterDelete.status !== 'refused') return;
        expect(afterDelete.errors).toEqual([
            'DSL execution error: lfo is not defined (line 1)',
        ]);
        expect(registry.snapshots.has('const:lfo')).toBe(true);

        const fixed = await runSubprograms(
            ['lead: $saw("c4").lpf(800)', 'bass: $saw("g2")'].join('\n'),
            registry,
        );
        expect(fixed.status).toBe('ok');
        if (fixed.status !== 'ok') return;
        expect(fixed.diff.removedSlots).toEqual(['const:lfo']);
        expect(fixed.diff.updatedSlots).toEqual(['track:lead', 'track:bass']);
        expect(
            fixed.execution.patch.modules.some((m) => m.id === 'lfo/$sine-1'),
        ).toBe(false);
        expect(validatePatchGraph(fixed.execution.patch)).toEqual([]);
    });
    it('refuses a shared const edit while any track that reads it is broken', async () => {
        const registry = new SlotRegistry();

        const init = await runSubprograms(
            [
                'const root = "c3"',
                'bass: $saw(root)',
                'lead: $sine(root)',
                'drums: $noise("white").amp(0.1)',
            ].join('\n'),
            registry,
        );
        expect(init.status).toBe('ok');

        const blocked = await runSubprograms(
            [
                'const root = "d3"',
                'bass: $saw(root)',
                'lead: $sine(',
                'drums: $noise("pink").amp(0.1)',
            ].join('\n'),
            registry,
        );
        expect(blocked.status).toBe('refused');
        expect(registry.snapshots.get('const:root')?.sourceText).toBe(
            'const root = "c3"',
        );

        const unblocked = await runSubprograms(
            [
                'const root = "d3"',
                'bass: $saw(root)',
                'lead: $sine(root)',
                'drums: $noise("pink").amp(0.1)',
            ].join('\n'),
            registry,
        );
        expect(unblocked.status).toBe('ok');
        if (unblocked.status !== 'ok') return;
        expect(unblocked.diff.updatedSlots).toEqual([
            'const:root',
            'track:drums',
        ]);
        expect(validatePatchGraph(unblocked.execution.patch)).toEqual([]);
    });
    it('runs full top-level JS/TS (function, let, destructuring, loops, indirect mutation) and refuses a runtime error in any of it', async () => {
        const registry = new SlotRegistry();
        const v1 = [
            'const cfg = { cutoff: 800 }',
            'function bump() { cfg.cutoff = 1200 }',
            'bump()',
            'const [noteA, noteB] = ["c3", "g2"]',
            'let level = 2',
            'for (let i = 0; i < 2; i++) { level += 0.5 }',
            'keys: $saw(noteA).lpf(cfg.cutoff).amp(level)',
            'bass: $sine(noteB)',
        ].join('\n');

        const init = await runSubprograms(v1, registry);
        expect(init.status).toBe('ok');
        if (init.status !== 'ok') return;
        expect(validatePatchGraph(init.execution.patch)).toEqual([]);

        const v2 = [
            'const cfg = { cutoff: 800 }',
            'function bump() { throw new Error("boom"); cfg.cutoff = 1200 }',
            'bump()',
            'const [noteA, noteB] = ["c3", "g2"]',
            'let level = 2',
            'for (let i = 0; i < 2; i++) { level += 0.5 }',
            'keys: $saw(noteA).lpf(cfg.cutoff).amp(level)',
            'bass: $sine(noteB).amp(0.5)',
        ].join('\n');

        const broken = await runSubprograms(v2, registry);
        expect(broken.status).toBe('refused');
        if (broken.status !== 'refused') return;
        expect(broken.errors).toEqual([expect.stringContaining('boom')]);
        expect(registry.snapshots.get('track:bass')?.sourceText).toBe(
            'bass: $sine(noteB)',
        );

        const fixed = await runSubprograms(
            v2.replace('throw new Error("boom"); ', ''),
            registry,
        );
        expect(fixed.status).toBe('ok');
        if (fixed.status !== 'ok') return;
        expect(fixed.diff.updatedSlots).toEqual(['track:bass']);
        expect(validatePatchGraph(fixed.execution.patch)).toEqual([]);
    });
    it('preserves closure identity, helper-function track ownership and Object.assign, and refuses a const that breaks a module downstream', async () => {
        const registry = new SlotRegistry();
        const v1 = [
            'let count = 1, inc = () => { count += 1 }',
            'inc()',
            'const cfg = { cutoff: 800 }',
            'Object.assign(cfg, { cutoff: 1000 })',
            'function voice(n: string) { return $saw(n).lpf(cfg.cutoff).amp(count) }',
            'bass: voice("c2")',
            'lead: $sine("e4")',
        ].join('\n');

        const init = await runSubprograms(v1, registry);
        expect(init.status).toBe('ok');
        if (init.status !== 'ok') return;
        expect(validatePatchGraph(init.execution.patch)).toEqual([]);
        // Modules created inside `voice("c2")` must belong to `track:bass`, NOT `const:voice`!
        const bassSlot = init.execution.patch.slots?.find(
            (s) => s.id === 'track:bass',
        );
        expect(bassSlot?.moduleIds.length).toBeGreaterThan(0);
        // `inc()` mutated the SAME outer `count` binding (`1 -> 2`), so `amp` received 2!
        const ampMod = init.execution.patch.modules.find((m) =>
            m.id.startsWith('bass/$amp'),
        );
        expect(ampMod?.params).toMatchObject({ factor: 2 });

        const v2 = [
            'let count = 1, inc = () => { count += 1 }',
            'inc()',
            'const cfg = { cutoff: NaN }',
            'Object.assign(cfg, { cutoff: NaN })',
            'function voice(n: string) { return $saw(n).lpf(cfg.cutoff).amp(count) }',
            'bass: voice("c2")',
            'lead: $sine("g4")',
        ].join('\n');
        const refused = await runSubprograms(v2, registry);
        expect(refused.status).toBe('refused');
        if (refused.status !== 'refused') return;
        expect(refused.errors).toEqual([expect.stringContaining('got NaN')]);
        expect(registry.snapshots.get('track:lead')?.sourceText).toBe(
            'lead: $sine("e4")',
        );
    });

    it('runs a scoped update of a track that taps a sibling whose edit is broken', async () => {
        const registry = new SlotRegistry();

        const init = await runSubprograms(
            [
                'kick: $tr909.kick($`0 0 0 0`)',
                'bass: $saw("c2").comp({ sidechain: kick })',
            ].join('\n'),
            registry,
        );
        expect(init.status).toBe('ok');

        const updated = await runSubprograms(
            [
                'kick: $tr909.kick(',
                'bass: $saw("g2").comp({ sidechain: kick })',
            ].join('\n'),
            registry,
            new Set(['track:bass']),
        );
        expect(updated.status).toBe('ok');
        if (updated.status !== 'ok') return;
        expect(updated.diff.updatedSlots).toEqual(['track:bass']);
        expect(updated.diff.unchangedSlots).toEqual(['track:kick']);
        expect(validatePatchGraph(updated.execution.patch)).toEqual([]);
    });
    it('refuses a first run with a broken track and commits nothing', async () => {
        const registry = new SlotRegistry();

        const res = await runSubprograms(
            ['bass: $saw("c2")', 'newLead: $sine('].join('\n'),
            registry,
        );
        expect(res.status).toBe('refused');
        if (res.status !== 'refused') return;
        expect(res.diagnostics).toHaveLength(1);
        expect(registry.snapshots.size).toBe(0);
    });
    it('refuses an update with an invalid module param, naming its line', async () => {
        const registry = new SlotRegistry();

        const init = await runSubprograms(
            ['bass: $saw("c2").lpf(800)', 'lead: $sine("e4")'].join('\n'),
            registry,
        );
        expect(init.status).toBe('ok');

        const invalidRes = await runSubprograms(
            ['bass: $saw("c2").lpf(NaN)', 'lead: $sine("g4")'].join('\n'),
            registry,
        );
        expect(invalidRes.status).toBe('refused');
        if (invalidRes.status !== 'refused') return;
        expect(invalidRes.errors).toEqual([
            'DSL execution error: $lpf at line 1: parameter `cutoff` must be a finite number, got NaN',
        ]);
        expect(registry.snapshots.get('track:lead')?.sourceText).toBe(
            'lead: $sine("e4")',
        );
    });
    it('supports claimed-slot scoped updates without applying unclaimed edits', async () => {
        const registry = new SlotRegistry();

        await runSubprograms(
            ['bass: $saw("c2")', 'lead: $sine("e4")'].join('\n'),
            registry,
        );

        const scoped = await runSubprograms(
            ['bass: $saw("f2")', 'lead: $sine("g4")'].join('\n'),
            registry,
            new Set(['track:lead']),
        );
        expect(scoped.status).toBe('ok');
        if (scoped.status !== 'ok') return;
        expect(scoped.diff.updatedSlots).toEqual(['track:lead']);
        expect(scoped.diff.unchangedSlots).toEqual(['track:bass']);
        expect(registry.snapshots.get('track:bass')?.sourceText).toBe(
            'bass: $saw("c2")',
        );
        expect(registry.snapshots.get('track:lead')?.sourceText).toBe(
            'lead: $sine("g4")',
        );
    });

    it('applies global settings called from helpers and conditionals', async () => {
        const tempoOf = (res: Awaited<ReturnType<typeof runSubprograms>>) => {
            if (res.status !== 'ok') return undefined;
            const clock = res.execution.patch.modules.find(
                (m) => m.id === 'ROOT_CLOCK',
            );
            return (clock?.params as { tempo?: number })?.tempo;
        };

        const fromHelper = await runSubprograms(
            [
                'function setup() { $setTempo(128) }',
                'setup()',
                'lead: $sine("e4")',
            ].join('\n'),
            new SlotRegistry(),
        );
        expect(fromHelper.status).toBe('ok');
        expect(tempoOf(fromHelper)).toBe(128);

        const fromConditional = await runSubprograms(
            [
                'const fast = true',
                'if (fast) $setTempo(160)',
                'lead: $sine("e4")',
            ].join('\n'),
            new SlotRegistry(),
        );
        expect(fromConditional.status).toBe('ok');
        expect(tempoOf(fromConditional)).toBe(160);

        const fromTrack = await runSubprograms(
            'bass: (() => { $setTempo(180); return $saw("d2") })()',
            new SlotRegistry(),
        );
        expect(fromTrack.status).toBe('ok');
        expect(tempoOf(fromTrack)).toBe(180);
    });

    it('never transfers module state between tracks both patches have, and keeps it across a rename', async () => {
        const run = async (source: string) => {
            const res = await runSubprograms(source, new SlotRegistry());
            if (res.status !== 'ok') throw new Error(res.status);
            return res.execution.patch;
        };
        const playing = await run('bass: $saw("c2")\nlead: $saw("e2")');

        const swapped = reconcilePatchBySimilarity(
            await run('bass: $saw("e2")\nlead: $saw("c2")'),
            playing,
        );
        expect(swapped.moduleIdRemap['bass/$saw-1']).toBeUndefined();
        expect(swapped.moduleIdRemap['lead/$saw-1']).toBeUndefined();

        const renamed = reconcilePatchBySimilarity(
            await run('bass: $saw("c2")\npad: $saw("e2")'),
            playing,
        );
        expect(renamed.moduleIdRemap['lead/$saw-1']).toBe('pad/$saw-1');
    });

    it('clears every track when the buffer becomes empty', async () => {
        const registry = new SlotRegistry();
        await runSubprograms('bass: $saw("c2")', registry);

        const cleared = await runSubprograms('', registry);
        expect(cleared.status).toBe('ok');
        if (cleared.status !== 'ok') return;
        expect(cleared.diff.removedSlots).toEqual(['track:bass']);
        expect(registry.snapshots.size).toBe(0);
        expect(validatePatchGraph(cleared.execution.patch)).toEqual([]);
    });

    it('runs a scoped update past broken and edited slots it does not target', async () => {
        const registry = new SlotRegistry();
        await runSubprograms(
            ['const k = "c3"', 'lead: $saw(k)', 'bass: $saw("c2")'].join('\n'),
            registry,
        );

        const source = [
            'const k = "d3"',
            'verb: $bus(',
            'const tap = verb',
            'lead: $saw(k).track({ sends: [verb, 2] })',
            'bass: $saw("g2")',
        ].join('\n');
        expect((await runSubprograms(source, registry)).status).toBe('refused');

        const res = await runSubprograms(
            source,
            registry,
            new Set(['track:bass']),
        );
        expect(res.status).toBe('ok');
        if (res.status !== 'ok') return;
        expect(res.diff.updatedSlots).toEqual(['track:bass']);
        expect(res.diff.unchangedSlots).toEqual(['const:k', 'track:lead']);
        expect(registry.snapshots.get('const:k')?.sourceText).toBe(
            'const k = "c3"',
        );
        expect(validatePatchGraph(res.execution.patch)).toEqual([]);
    });
    it('remaps multiline callEndLines and vuMeter sourceLocations onto the editor in a scoped run', async () => {
        const registry = new SlotRegistry();
        await runSubprograms(
            ['bass: $saw("c2")', 'lead: $sine(\n  "e4"\n)'].join('\n'),
            registry,
        );

        const scoped = await runSubprograms(
            ['bass: $saw(', 'lead: $sine(\n  "g4"\n)'].join('\n'),
            registry,
            new Set(['track:lead']),
        );
        expect(scoped.status).toBe('ok');
        if (scoped.status !== 'ok') return;
        const leadMeter = scoped.execution.patch.vuMeters.find(
            (m) => m.key === 'lead',
        ) as { sourceLocation?: { line: number } } | undefined;
        expect(leadMeter?.sourceLocation?.line).toBe(2);
        const endLines = Object.values(scoped.execution.callEndLines);
        expect(endLines).toContain(4);
    });

    it('emits first-class PatchMixerSpec, PatchSlotSpec[], and ControlGroupSpec[] passing Rust validation', async () => {
        const registry = new SlotRegistry();
        const res = await runSubprograms(
            [
                '$setMainGain(4.2)',
                'const root = "c2"',
                'drums: $group()',
                'verb: $bus((sig) => sig)',
                '_kick$drums: $saw(root).lpf($slider("cutoff", 3, 0, 5)).track({ sends: [verb, 2.5] })',
                's_lead: $sine("e4")',
            ].join('\n'),
            registry,
        );
        expect(res.status).toBe('ok');
        if (res.status !== 'ok') return;

        const { patch } = res.execution;
        expect(validatePatchGraph(patch)).toEqual([]);

        // First-class mixer structure
        expect(patch.mixer).toBeDefined();
        expect(patch.mixer?.outputModuleId).toBe('ROOT_OUTPUT');
        expect(patch.mixer?.mainGainModuleId).toBe('__vuGain_main');
        const byKey = new Map(
            (patch.mixer?.strips ?? []).map((s) => [s.key, s]),
        );
        expect(byKey.get('drums')?.kind).toBe('group');
        expect(byKey.get('verb')?.kind).toBe('bus');
        expect(byKey.get('kick')?.group).toBe('drums');
        expect(byKey.get('kick')?.mute).toBe(true);
        expect(byKey.get('kick')?.sends).toEqual([
            expect.objectContaining({ busKey: 'verb', level: 2.5 }),
        ]);
        expect(byKey.get('lead')?.solo).toBe(true);

        // First-class slot ownership
        const slotById = new Map((patch.slots ?? []).map((s) => [s.id, s]));
        expect(slotById.get('track:drums')?.kind).toBe('group');
        expect(slotById.get('track:verb')?.kind).toBe('bus');
        expect(slotById.get('track:kick')?.hardDeps).toEqual(['const:root']);
        expect(slotById.get('track:kick')?.symbolicDeps).toEqual(
            expect.arrayContaining(['track:drums', 'track:verb']),
        );
        expect(slotById.get('track:kick')?.moduleIds).toContain('kick/$saw-1');
        expect(slotById.get('track:lead')?.moduleIds).toContain('lead/$sine-1');

        // First-class control groups linked to owning slot
        expect(patch.controlGroups).toEqual([
            expect.objectContaining({
                controlModuleIds: [expect.stringContaining('cutoff')],
                path: ['drums', 'kick'],
                slotId: 'track:kick',
            }),
        ]);
    });

    it('Rust validatePatchGraph accepts an audio-valid patch whatever its slot metadata says', async () => {
        const registry = new SlotRegistry();
        const res = await runSubprograms(
            ['bass: $saw("c2")', 'lead: $sine("e4")'].join('\n'),
            registry,
        );
        expect(res.status).toBe('ok');
        if (res.status !== 'ok') return;

        const corrupted = structuredClone(res.execution.patch);
        const bassSlot = corrupted.slots?.find((s) => s.id === 'track:bass');
        const leadSlot = corrupted.slots?.find((s) => s.id === 'track:lead');
        expect(bassSlot && leadSlot).toBeTruthy();
        leadSlot!.moduleIds.push(bassSlot!.moduleIds[0]);

        expect(validatePatchGraph(corrupted)).toEqual([]);
    });

    it('attributes nested/empty $cGroup, $setEndOfChainCb, and signal-modulated mixer controls cleanly', async () => {
        const registry = new SlotRegistry();
        const res = await runSubprograms(
            [
                '$setEndOfChainCb((sig) => sig.lpf("4000hz"))',
                'const lfo = $sine("1hz")',
                'const unnamed = $cGroup("")',
                'const custom = $cGroup("lead")',
                'bass: $saw("c2").lpf($slider("cut", 2, 0, 5, custom)).gain($slider("g", 4, 0, 5, unnamed)).track({ gain: lfo })',
                'lead: $sine("e4")',
            ].join('\n'),
            registry,
        );
        expect(res.status).toBe('ok');
        if (res.status !== 'ok') return;
        expect(validatePatchGraph(res.execution.patch)).toEqual([]);

        const eocSlot = res.execution.patch.slots?.find(
            (s) => s.id === 'setting:$setEndOfChainCb',
        );
        expect(eocSlot?.moduleIds.length).toBeGreaterThan(0);

        // Explicit $cGroup("lead") used inside track:bass attributes to track:bass via control offset
        const customGroup = res.execution.patch.controlGroups?.find(
            (g) => g.path.length === 1 && g.path[0] === 'lead',
        );
        expect(customGroup?.slotId).toBe('track:bass');

        // Empty-label $cGroup("") passes Rust validation
        const emptyGroup = res.execution.patch.controlGroups?.find(
            (g) => g.path.length === 1 && g.path[0] === '',
        );
        expect(emptyGroup?.slotId).toBe('track:bass');

        // Signal-modulated track gain leaves gainModuleId unset (locked)
        const bassStrip = res.execution.patch.mixer?.strips.find(
            (s) => s.key === 'bass',
        );
        expect(bassStrip?.gainModuleId).toBeUndefined();
    });

    it('remaps __argument_spans on scoped runs and keeps inline UI aligned on valid partially-spliced slots', async () => {
        const registry = new SlotRegistry();

        const v1 = [
            'bass: $saw("c2").lpf(800)',
            'lead: $saw($`c4 e4 g4`)',
        ].join('\n');
        const init = await runSubprograms(v1, registry);
        expect(init.status).toBe('ok');

        // Scoped run: the untargeted `bass` is broken and shorter in the editor
        // than committed, shifting `lead`'s pattern offsets; `__argument_spans`
        // must remap to live offsets.
        const v2 = ['bass: $saw("c2").', 'lead: $saw($`c4 e4 b4`)'].join('\n');
        const scoped = await runSubprograms(
            v2,
            registry,
            new Set(['track:lead']),
        );
        expect(scoped.status).toBe('ok');
        if (scoped.status !== 'ok') return;

        const cycleMod = scoped.execution.patch.modules.find(
            (m) => m.id.startsWith('lead/') && m.moduleType === '$cycle',
        );
        const spans = (
            cycleMod?.params as {
                __argument_spans?: Record<
                    string,
                    { start: number; end: number }
                >;
            }
        )?.__argument_spans;
        expect(spans).toBeDefined();
        const firstSpan = Object.values(spans!)[0];
        expect(v2.slice(firstSpan.start, firstSpan.end)).toContain('c4 e4 b4');

        // Partially-spliced valid slot via `editorSource` (Peer A applied pattern,
        // Peer B has uncommitted `tone` + mute `_kick` on the same track):
        // VU meter, slider, scope, and unchanged pattern spans all survive aligned!
        const committedSnap =
            'kick: $tr808.kick($`x ~ x x`, { tone: 0.5, decay: 0.4 }).lpf($slider("cutoff", 1200, 100, 5000)).scope()';
        const editorLive =
            '_kick: $tr808.kick($`x ~ x x`, { tone: 0.85, decay: 0.4 }).lpf($slider("cutoff", 1200, 100, 5000)).scope()';
        const peerReg = new SlotRegistry();
        const splicedRes = await executeSlotSubprograms(
            committedSnap,
            schemas,
            peerReg,
            testTranspiler,
            {
                editorSource: editorLive,
                sampleRate: 48_000,
                validatePatch: validatePatchGraph,
            },
        );
        expect(splicedRes.status).toBe('ok');
        if (splicedRes.status !== 'ok') return;

        const vu = splicedRes.execution.patch.vuMeters.find(
            (m) => m.key === 'kick',
        ) as { sourceLocation?: { offset: number; line: number } } | undefined;
        expect(vu?.sourceLocation?.offset).toBe(0);

        const slider = splicedRes.execution.sliders.find(
            (s) => s.label === 'cutoff',
        );
        expect(slider?.sourceLocation?.offset).toBe(
            editorLive.indexOf('$slider'),
        );

        const scope = splicedRes.execution.patch.scopes[0] as
            { sourceLocation?: { offset: number } } | undefined;
        expect(scope?.sourceLocation?.offset).toBeDefined();

        const kickCycle = splicedRes.execution.patch.modules.find(
            (m) => m.id.startsWith('kick/') && m.moduleType === '$cycle',
        );
        const kickSpans = (
            kickCycle?.params as {
                __argument_spans?: Record<
                    string,
                    { start: number; end: number }
                >;
            }
        )?.__argument_spans;
        expect(kickSpans).toBeDefined();
        const kickSpan = Object.values(kickSpans!)[0];
        expect(editorLive.slice(kickSpan.start, kickSpan.end)).toContain(
            'x ~ x x',
        );

        // When the pattern literal itself is uncommitted in `editorSource`, its
        // `__argument_spans` are dropped while slider/VU/scope stay visible.
        const editorChangedPat =
            'kick: $tr808.kick($`x x x x`, { tone: 0.5, decay: 0.4 }).lpf($slider("cutoff", 1200, 100, 5000)).scope()';
        const patDiffRes = await executeSlotSubprograms(
            committedSnap,
            schemas,
            new SlotRegistry(),
            testTranspiler,
            {
                editorSource: editorChangedPat,
                sampleRate: 48_000,
                validatePatch: validatePatchGraph,
            },
        );
        expect(patDiffRes.status).toBe('ok');
        if (patDiffRes.status !== 'ok') return;
        const patCycle = patDiffRes.execution.patch.modules.find(
            (m) => m.id.startsWith('kick/') && m.moduleType === '$cycle',
        );
        expect(
            (patCycle?.params as Record<string, unknown>)?.__argument_spans,
        ).toBeUndefined();
        expect(patDiffRes.execution.sliders[0]?.sourceLocation?.offset).toBe(
            editorChangedPat.indexOf('$slider'),
        );
    });

    it('refuses a scoped run whose targeted track throws against the committed patch', async () => {
        const registry = new SlotRegistry();
        const v1 = [
            'const state = { ran: false }',
            'a: (() => { state.ran = true; return $saw("c2"); })()',
            'b: $sine("e4")',
            'c: $saw("g3")',
        ].join('\n');
        const init = await runSubprograms(v1, registry);
        expect(init.status).toBe('ok');

        // The committed `a` still sets `state.ran`, so the edited `b` throws.
        const v2 = [
            'const state = { ran: false }',
            'a: $saw("c2").',
            'b: (() => { if (state.ran) throw new Error("targeted-throw"); return $sine("g4"); })()',
            'c: $saw("a3")',
        ].join('\n');
        const refused = await runSubprograms(
            v2,
            registry,
            new Set(['track:b', 'track:c']),
        );
        expect(refused.status).toBe('refused');
        if (refused.status !== 'refused') return;
        expect(refused.errors).toEqual([
            expect.stringMatching(/targeted-throw.*\(line 3\)/),
        ]);
        expect(registry.snapshots.get('track:c')?.sourceText).toBe(
            'c: $saw("g3")',
        );

        const res = await runSubprograms(v2, registry, new Set(['track:c']));
        expect(res.status).toBe('ok');
        if (res.status !== 'ok') return;
        expect(res.diff.updatedSlots).toEqual(['track:c']);
        expect(validatePatchGraph(res.execution.patch)).toEqual([]);
    });
    it('attributes hoisted nested var modules and refuses enum, namespace and reassigned-function errors', async () => {
        const registry = new SlotRegistry();
        const v1 = [
            'const cfg = { cutoff: 800 }',
            'let bump: () => void',
            'bump = () => { cfg.cutoff = 1200 }',
            'bump()',
            'if (true) { var leadNote = "c4"; var lfo = $sine(0.5) }',
            'enum Gain { Lo = 1, Hi = 2 }',
            'namespace N { export const mul = 0.5 }',
            'keys: $saw("c3").lpf(cfg.cutoff).amp(Gain.Lo * N.mul)',
            'lead: $saw(leadNote).lpf(lfo.range(200, 2000))',
            'bass: $sine("e4")',
        ].join('\n');
        const init = await runSubprograms(v1, registry);
        expect(init.status).toBe('ok');
        if (init.status !== 'ok') return;
        expect(validatePatchGraph(init.execution.patch)).toEqual([]);

        // Module created inside `if (true) { var lfo = $sine(0.5) }` is attributed to `stmt:leadNote,lfo`
        const ifSlot = init.execution.patch.slots?.find(
            (s) => s.id === 'stmt:leadNote,lfo',
        );
        expect(ifSlot?.moduleIds.length).toBeGreaterThan(0);

        const refusal = async (source: string) => {
            const res = await runSubprograms(
                source.replace('bass: $sine("e4")', 'bass: $sine("g4")'),
                registry,
            );
            return res.status === 'refused' ? res.errors : res.status;
        };
        expect(
            await refusal(
                v1.replace(
                    'enum Gain { Lo = 1, Hi = 2 }',
                    'enum Gain { Lo = 1, Hi = (() => { throw new Error("enum-boom") })() }',
                ),
            ),
        ).toEqual([expect.stringContaining('enum-boom')]);
        expect(
            await refusal(
                v1.replace(
                    'namespace N { export const mul = 0.5 }',
                    'namespace N { export const mul = 0.5; throw new Error("ns-boom") }',
                ),
            ),
        ).toEqual([expect.stringContaining('ns-boom')]);
        expect(
            await refusal(
                v1.replace(
                    'bump = () => { cfg.cutoff = 1200 }',
                    'bump = () => { throw new Error("bump-boom"); cfg.cutoff = 1200 }',
                ),
            ),
        ).toEqual([expect.stringContaining('bump-boom')]);
        expect(registry.snapshots.get('track:bass')?.sourceText).toBe(
            'bass: $sine("e4")',
        );
    });
    it('drops a deleted mutating statement, and keeps orders unique when a scoped run keeps a deleted const', async () => {
        const registry = new SlotRegistry();
        const v1 = [
            'const cfg = { cutoff: 800 }',
            'cfg.cutoff = 1200',
            'keys: $saw("c3").lpf(cfg.cutoff)',
            'lead: $sine("e4").lpf(cfg.cutoff)',
        ].join('\n');
        const init = await runSubprograms(v1, registry);
        expect(init.status).toBe('ok');

        const v2 = [
            'const cfg = { cutoff: 800 }',
            'keys: $saw("c3").lpf(cfg.cutoff)',
            'lead: $sine("g4").lpf(cfg.cutoff)',
        ].join('\n');
        const res = await runSubprograms(v2, registry);
        expect(res.status).toBe('ok');
        if (res.status !== 'ok') return;
        expect(res.diff.removedSlots).toEqual(['stmt:cfg']);
        const leadLpf = res.execution.patch.modules.find((m) =>
            m.id.startsWith('lead/$lpf'),
        );
        expect(leadLpf?.params).toMatchObject({ cutoff: 800 });
        expect(validatePatchGraph(res.execution.patch)).toEqual([]);

        // A scoped run keeps the committed `const a` the text lacks, ahead of
        // the track that reads it, beside newly inserted slots.
        const orderReg = new SlotRegistry();
        await runSubprograms(
            [
                'const a = "c2"',
                'const b = "e4"',
                't1: $saw(a)',
                't2: $sine(b)',
            ].join('\n'),
            orderReg,
        );
        const scoped = await runSubprograms(
            [
                'const c = "g3"',
                'const b = "e4"',
                't1: $saw(a)',
                't2: $sine(b)',
                't3: $saw(c)',
            ].join('\n'),
            orderReg,
            new Set(['track:t3']),
        );
        expect(scoped.status).toBe('ok');
        if (scoped.status !== 'ok') return;
        expect(scoped.diff.addedSlots).toEqual(['const:c', 'track:t3']);
        expect(scoped.diff.removedSlots).toEqual([]);
        const orders = [...scoped.plan.nextCommitted.values()].map(
            (s) => s.order,
        );
        expect(new Set(orders).size).toBe(orders.length);
        expect(scoped.plan.nextCommitted.get('const:a')!.order).toBeLessThan(
            scoped.plan.nextCommitted.get('track:t1')!.order,
        );
        expect(validatePatchGraph(scoped.execution.patch)).toEqual([]);
    });
    it('refuses an update when an unchanged track stops running, keeping it committed', async () => {
        const registry = new SlotRegistry();
        let kickExists = true;
        const run = (source: string) =>
            executeSlotSubprograms(source, schemas, registry, testTranspiler, {
                loadWav: (path: string) => {
                    if (!kickExists) {
                        throw new Error(`No such file ${path}`);
                    }
                    return loadWav(path);
                },
                sampleRate: 48_000,
                validatePatch: validatePatchGraph,
            });
        const drums =
            "drums: (() => { $wavMeta('/wavs/kick.wav'); return $sine('c3') })()";

        const first = await run([drums, 'bass: $saw("c2")'].join('\n'));
        expect(first.status).toBe('ok');

        kickExists = false;
        const second = await run([drums, 'bass: $saw("d2")'].join('\n'));
        expect(second.status).toBe('refused');
        if (second.status !== 'refused') return;
        expect(second.errors).toEqual([
            expect.stringContaining('No such file'),
        ]);
        expect(registry.snapshots.has('track:drums')).toBe(true);
        expect(registry.snapshots.get('track:bass')?.sourceText).toBe(
            'bass: $saw("c2")',
        );
    });
    it('keeps slots separate when assembling committed snapshots without semicolons', () => {
        const slot = (id: string, sourceText: string): CommittedSlot => ({
            hardDeps: [],
            hoisted: false,
            id,
            kind: 'statement',
            name: null,
            order: 0,
            sourceText,
            symbolicDeps: [],
        });
        const assembled = assembleCommittedSource([
            slot('const:a', 'const a = [1]'),
            slot('stmt:0', '[a].forEach(() => {})'),
        ]);
        const tree = buildPatchDocumentTree(
            parseShoreline(assembled, { cache: false, recover: true }),
        );
        const runtime = tree.slots.filter((s) => s.kind !== 'type');
        expect(runtime.map((s) => s.sourceText.replace(/\s*;$/, ''))).toEqual([
            'const a = [1]',
            '[a].forEach(() => {})',
        ]);
        const ranges = assembledSlotRanges([
            slot('const:a', 'const a = [1]'),
            slot('stmt:0', '[a].forEach(() => {})'),
        ]);
        expect(ranges.map((r) => assembled.slice(r.start, r.end))).toEqual([
            'const a = [1]',
            '[a].forEach(() => {})',
        ]);
    });

    it('remaps a scoped run onto the editor text once, whatever separates its slots', async () => {
        const registry = new SlotRegistry();
        await runSubprograms(
            ['bass: $saw("c2").scope()', 'lead: $sine("e4")'].join('\n'),
            registry,
        );
        const source = [
            '',
            '// spacer',
            '',
            'bass: $saw("c2").scope()',
            '',
            'lead: (() => { throw new Error("broken") })()',
        ].join('\n');
        const res = await executeSlotSubprograms(
            source,
            schemas,
            registry,
            testTranspiler,
            {
                autoCommit: false,
                sampleRate: 48_000,
                targetSlotIds: new Set(['track:bass']),
            },
        );
        expect(res.status).toBe('ok');
        if (res.status !== 'ok') return;
        expect(res.plan.isComplete).toBe(false);
        const scopeOffset = () =>
            (
                res.execution.patch.scopes[0] as
                    { sourceLocation?: { offset: number } } | undefined
            )?.sourceLocation?.offset;
        const inSource = scopeOffset();
        expect(inSource).toBeGreaterThanOrEqual(source.indexOf('bass:'));

        const header = '// header\n';
        res.remapForEditor(header + source);
        expect(scopeOffset()).toBe(inSource! + header.length);
    });

    it('moves a call end line with lines inserted inside the call on an aligned slot', async () => {
        const committed = [
            'kick: $tr808.kick($`x ~ x x`, {',
            '  tone: 0.5,',
            '}).scope()',
        ].join('\n');
        const editor = [
            'kick: $tr808.kick($`x ~ x x`, {',
            '  tone: 0.5,',
            '  decay: 0.4,',
            '}).scope()',
        ].join('\n');
        const res = await executeSlotSubprograms(
            committed,
            schemas,
            new SlotRegistry(),
            testTranspiler,
            { editorSource: editor, sampleRate: 48_000 },
        );
        expect(res.status).toBe('ok');
        if (res.status !== 'ok') return;
        expect(Math.max(...Object.values(res.execution.callEndLines))).toBe(4);
    });

    it('refuses an update whose emitted program has an error, unless it falls in an untargeted slot', async () => {
        const registry = new SlotRegistry();
        const marker = '__emit_error__';
        const refusingTranspiler: SlotSubprogramTranspiler = {
            async transpile(loweredCode: string) {
                const at = loweredCode.indexOf(marker);
                if (at === -1) {
                    return testTranspiler.transpile(loweredCode);
                }
                return {
                    diagnostics: [
                        {
                            code: 'SYNTAX',
                            end: at + marker.length,
                            message: 'Unexpected token',
                            start: at,
                        },
                    ],
                    status: 'refused' as const,
                };
            },
        };
        const run = (source: string, targetSlotIds?: ReadonlySet<string>) =>
            executeSlotSubprograms(
                source,
                schemas,
                registry,
                refusingTranspiler,
                {
                    sampleRate: 48_000,
                    targetSlotIds,
                    validatePatch: validatePatchGraph,
                },
            );

        await run(['bass: $saw("c2")', 'lead: $sine("e4")'].join('\n'));
        const source = [
            'bass: $saw("d2")',
            `lead: (() => { const m = "${marker}"; return $sine("g4") })()`,
        ].join('\n');

        const whole = await run(source);
        expect(whole.status).toBe('refused');
        if (whole.status !== 'refused') return;
        expect(
            whole.diagnostics.map((d) => [
                d.message,
                source.slice(d.start, d.end),
            ]),
        ).toEqual([['Unexpected token', marker]]);

        const targetingLead = await run(source, new Set(['track:lead']));
        expect(targetingLead.status).toBe('refused');
        if (targetingLead.status !== 'refused') return;
        expect(targetingLead.errors).toEqual([
            expect.stringMatching(/Unexpected token.*\(line 2\)/),
        ]);

        const targetingBass = await run(source, new Set(['track:bass']));
        expect(targetingBass.status).toBe('ok');
        if (targetingBass.status !== 'ok') return;
        expect(targetingBass.diff.updatedSlots).toEqual(['track:bass']);
        expect(targetingBass.diff.unchangedSlots).toEqual(['track:lead']);
    });
    it('refuses an update whose mixer stage fails validation, naming the module', async () => {
        const registry = new SlotRegistry();
        const validatePatch = (patch: PatchGraph) =>
            patch.modules.some(
                (m) => m.id.startsWith('lead/') && m.moduleType === '$saw',
            )
                ? [
                      {
                          field: 'input',
                          message: 'bad mixer stage',
                          moduleId: '__vuTap_lead',
                      },
                  ]
                : validatePatchGraph(patch);
        const run = (source: string) =>
            executeSlotSubprograms(source, schemas, registry, testTranspiler, {
                sampleRate: 48_000,
                validatePatch,
            });

        await run(['bass: $saw("c2")', 'lead: $sine("e4")'].join('\n'));
        const res = await run(
            ['bass: $saw("d2")', 'lead: $saw("e4")'].join('\n'),
        );
        expect(res.status).toBe('refused');
        if (res.status !== 'refused') return;
        expect(res.errors).toEqual([
            expect.stringMatching(/^input: bad mixer stage/),
        ]);
        expect(res.rejected?.errors[0]?.moduleId).toBe('__vuTap_lead');
        expect(registry.snapshots.get('track:lead')?.sourceText).toBe(
            'lead: $sine("e4")',
        );
    });
});
