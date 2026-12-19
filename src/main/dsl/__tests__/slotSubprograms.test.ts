import { validatePatchGraph } from '@modular/core';
import schemas from '@modular/core/schemas.json';
import { describe, expect, it } from 'vitest';
import { transpile } from '../../../lsp/__tests__/tscCompiler';
import { reconcilePatchBySimilarity } from '../../patchSimilarityRemap';
import {
    executeSl2Subprograms,
    type Sl2SubprogramTranspiler,
} from '../slotExecutor';
import { SlotRegistry } from '../slotRegistry';

const SOURCE_MAP_COMMENT = /(?:^|\n)\/\/# sourceMappingURL=\S*\s*$/;
const STRICT_DIRECTIVE = /^"use strict";/;

const testTranspiler: Sl2SubprogramTranspiler = {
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
    return executeSl2Subprograms(source, schemas, registry, testTranspiler, {
        sampleRate: 48_000,
        targetSlotIds,
        validatePatch: validatePatchGraph,
    });
}

describe('.sl2 sub-program partial execution & SlotRegistry', () => {
    it('updates a valid track while a sibling track has a syntax error, holding the broken track last-good', async () => {
        const registry = new SlotRegistry();

        const first = await runSubprograms(
            ['bass: $saw("c2")', 'lead: $sine("e4")'].join('\n'),
            registry,
        );
        expect(first.status).toBe('ok');
        if (first.status !== 'ok') return;
        expect(first.partial).toBe(false);
        expect(first.diff.addedSlots).toEqual(['track:bass', 'track:lead']);

        const second = await runSubprograms(
            ['bass: $saw("c2").', 'lead: $sine("g4")'].join('\n'),
            registry,
        );
        expect(second.status).toBe('ok');
        if (second.status !== 'ok') return;
        expect(second.partial).toBe(true);
        expect(second.diff.updatedSlots).toEqual(['track:lead']);
        expect(second.diff.staleSlots).toEqual(['track:bass']);
        expect(validatePatchGraph(second.execution.patch)).toEqual([]);

        // `lead` updated to g4 while `bass` held its last-good c2 module.
        const bassSaw = second.execution.patch.modules.find(
            (m) => m.id === 'bass/$saw-1',
        );
        const leadSine = second.execution.patch.modules.find(
            (m) => m.id === 'lead/$sine-1',
        );
        expect((bassSaw?.params as { freq?: unknown })?.freq).toEqual(
            (
                first.execution.patch.modules.find(
                    (m) => m.id === 'bass/$saw-1',
                )?.params as { freq?: unknown }
            )?.freq,
        );
        expect(
            (bassSaw?.params as Record<string, unknown>)?.__argument_spans,
        ).toBeUndefined();
        expect(leadSine?.params).not.toEqual(
            first.execution.patch.modules.find((m) => m.id === 'lead/$sine-1')
                ?.params,
        );
        // Partial run remaps synced slot source locations back to exact editor lines.
        expect(
            second.execution.sourceLocationMap.get('lead/$sine-1')?.line,
        ).toBe(2);
        // Stale slot's old source location is omitted rather than pointing at broken text.
        expect(
            second.execution.sourceLocationMap.get('bass/$saw-1'),
        ).toBeUndefined();
    });

    it('propagates upstream const syntax and runtime errors to dependents while unrelated tracks update', async () => {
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

        // Break `const lfo` with a syntax error and edit `bass`.
        const syntaxBroken = await runSubprograms(
            [
                'const lfo = $sine(',
                'lead: $saw("d4").lpf(lfo.range(200, 2000))',
                'bass: $saw("g2")',
            ].join('\n'),
            registry,
        );
        expect(syntaxBroken.status).toBe('ok');
        if (syntaxBroken.status !== 'ok') return;
        expect(syntaxBroken.diff.updatedSlots).toEqual(['track:bass']);
        expect(syntaxBroken.diff.staleSlots).toEqual([
            'const:lfo',
            'track:lead',
        ]);
        expect(validatePatchGraph(syntaxBroken.execution.patch)).toEqual([]);

        // Break `const lfo` with a runtime error and edit `bass` again.
        const runtimeBroken = await runSubprograms(
            [
                'const lfo = $hzToV(-1)',
                'lead: $saw("e4").lpf(lfo)',
                'bass: $saw("a2")',
            ].join('\n'),
            registry,
        );
        expect(runtimeBroken.status).toBe('ok');
        if (runtimeBroken.status !== 'ok') return;
        expect(runtimeBroken.diff.updatedSlots).toEqual(['track:bass']);
        expect(runtimeBroken.diff.staleSlots).toEqual([
            'const:lfo',
            'track:lead',
        ]);
        expect(validatePatchGraph(runtimeBroken.execution.patch)).toEqual([]);
    });

    it('pins a deleted upstream DSP const while a stale dependent track still cables to it, then GCs once fixed', async () => {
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

        // Delete `const lfo` while `lead` still references `lfo` (throws ReferenceError at runtime).
        const afterDelete = await runSubprograms(
            [
                'lead: $saw("c4").lpf(lfo.range(200, 2000))',
                'bass: $saw("g2")',
            ].join('\n'),
            registry,
        );
        expect(afterDelete.status).toBe('ok');
        if (afterDelete.status !== 'ok') return;
        expect(afterDelete.diff.updatedSlots).toEqual(['track:bass']);
        expect(afterDelete.diff.staleSlots).toEqual(['track:lead']);
        expect(afterDelete.diff.pinnedDeletedSlots).toEqual(['const:lfo']);
        // `const:lfo`'s module stays alive so `lead`'s cables remain valid in Rust!
        expect(
            afterDelete.execution.patch.modules.some(
                (m) => m.id === 'lfo/$sine-1',
            ),
        ).toBe(true);
        expect(validatePatchGraph(afterDelete.execution.patch)).toEqual([]);

        // Now fix `lead` without `lfo` -> `const:lfo` is cleanly garbage-collected.
        const fixed = await runSubprograms(
            ['lead: $saw("c4").lpf(800)', 'bass: $saw("g2")'].join('\n'),
            registry,
        );
        expect(fixed.status).toBe('ok');
        if (fixed.status !== 'ok') return;
        expect(fixed.partial).toBe(false);
        expect(fixed.diff.removedSlots).toEqual(['const:lfo']);
        expect(
            fixed.execution.patch.modules.some((m) => m.id === 'lfo/$sine-1'),
        ).toBe(false);
        expect(validatePatchGraph(fixed.execution.patch)).toEqual([]);
    });

    it('blocks a shared const update when any dependent track is errored, while unrelated tracks update', async () => {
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

        // Edit `const root` while `lead` has a syntax error, and also edit `drums`.
        const blocked = await runSubprograms(
            [
                'const root = "d3"',
                'bass: $saw(root)',
                'lead: $sine(',
                'drums: $noise("pink").amp(0.1)',
            ].join('\n'),
            registry,
        );
        expect(blocked.status).toBe('ok');
        if (blocked.status !== 'ok') return;
        expect(blocked.diff.updatedSlots).toEqual(['track:drums']);
        expect(blocked.diff.staleSlots).toEqual([
            'const:root',
            'track:bass',
            'track:lead',
        ]);
        const rootStatus = blocked.slotStatuses.find(
            (s) => s.id === 'const:root',
        );
        expect(rootStatus?.reason).toBe('blocked_by_dependent');
        expect(validatePatchGraph(blocked.execution.patch)).toEqual([]);

        // Once `lead` is fixed, `root`, `bass`, and `lead` all update together.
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
        expect(unblocked.partial).toBe(false);
        expect(unblocked.diff.updatedSlots).toEqual(['const:root']);
        expect(validatePatchGraph(unblocked.execution.patch)).toEqual([]);
    });

    it('runs full top-level JS/TS (function, let, destructuring, loops, indirect mutation) and isolates errors to dependent tracks', async () => {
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

        // Break `bump()` at runtime while editing `bass:` -> `const:bump`,
        // `stmt:0`, and `track:keys` hold last-good audio, while `track:bass` updates live.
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

        const partial = await runSubprograms(v2, registry);
        expect(partial.status).toBe('ok');
        if (partial.status !== 'ok') return;
        expect(partial.partial).toBe(true);
        expect(partial.diff.staleSlots).toContain('const:bump');
        expect(partial.diff.staleSlots).toContain('stmt:bump');
        expect(partial.diff.staleSlots).toContain('track:keys');
        expect(partial.diff.staleSlots).not.toContain('track:bass');
        expect(partial.diff.updatedSlots).toContain('track:bass');
        expect(validatePatchGraph(partial.execution.patch)).toEqual([]);

        // Editing shared destructured `const [noteA, noteB]` while `keys` is broken
        // is blocked atomically (so `noteA` and `noteB` never skew).
        const v3 = v2.replace('["c3", "g2"]', '["c3", "d2"]');
        const blocked = await runSubprograms(v3, registry);
        expect(blocked.status).toBe('ok');
        if (blocked.status !== 'ok') return;
        expect(blocked.partial).toBe(true);
        expect(blocked.diff.staleSlots).toContain('const:noteA,noteB');
        expect(validatePatchGraph(blocked.execution.patch)).toEqual([]);

        // Fixing `bump()` unblocks everything cleanly.
        const v4 = v3.replace('throw new Error("boom"); ', '');
        const fixed = await runSubprograms(v4, registry);
        expect(fixed.status).toBe('ok');
        if (fixed.status !== 'ok') return;
        expect(fixed.partial).toBe(false);
        expect(validatePatchGraph(fixed.execution.patch)).toEqual([]);
    });

    it('preserves closure identity, helper-function track ownership, Object.assign, and upstream const validation isolation', async () => {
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

        // Setting `cfg.cutoff = NaN` triggers a Rust validation error on `bass/$lpf`,
        // which must isolate `const:cfg` + `track:bass` while `track:lead` updates live!
        const v2 = [
            'let count = 1, inc = () => { count += 1 }',
            'inc()',
            'const cfg = { cutoff: NaN }',
            'Object.assign(cfg, { cutoff: NaN })',
            'function voice(n: string) { return $saw(n).lpf(cfg.cutoff).amp(count) }',
            'bass: voice("c2")',
            'lead: $sine("g4")',
        ].join('\n');
        const isolated = await runSubprograms(v2, registry);
        expect(isolated.status).toBe('ok');
        if (isolated.status !== 'ok') return;
        expect(isolated.diff.updatedSlots).toContain('track:lead');
        expect(isolated.diff.staleSlots).toContain('track:bass');
        expect(validatePatchGraph(isolated.execution.patch)).toEqual([]);
    });

    it('allows a track using symbolic TrackTap to update while the tapped sibling track is stale-running', async () => {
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
        );
        expect(updated.status).toBe('ok');
        if (updated.status !== 'ok') return;
        expect(updated.diff.updatedSlots).toEqual(['track:bass']);
        expect(updated.diff.staleSlots).toEqual(['track:kick']);
        expect(validatePatchGraph(updated.execution.patch)).toEqual([]);
    });

    it('treats a brand-new broken track as a Hole without affecting valid tracks', async () => {
        const registry = new SlotRegistry();

        const res = await runSubprograms(
            ['bass: $saw("c2")', 'newLead: $sine('].join('\n'),
            registry,
        );
        expect(res.status).toBe('ok');
        if (res.status !== 'ok') return;
        expect(res.partial).toBe(true);
        expect(res.diff.addedSlots).toEqual(['track:bass']);
        expect(res.diff.holeSlots).toEqual(['track:newLead']);
        expect(validatePatchGraph(res.execution.patch)).toEqual([]);
    });

    it('isolates Rust validation errors per slot so sibling tracks still update', async () => {
        const registry = new SlotRegistry();

        const init = await runSubprograms(
            ['bass: $saw("c2").lpf(800)', 'lead: $sine("e4")'].join('\n'),
            registry,
        );
        expect(init.status).toBe('ok');

        // Pass an out-of-range frequency to `$lpf` (rejected by Rust deserr/validator), while editing `lead`.
        const invalidRes = await runSubprograms(
            ['bass: $saw("c2").lpf(NaN)', 'lead: $sine("g4")'].join('\n'),
            registry,
        );
        expect(invalidRes.status).toBe('ok');
        if (invalidRes.status !== 'ok') return;
        expect(invalidRes.diff.updatedSlots).toEqual(['track:lead']);
        expect(invalidRes.diff.staleSlots).toEqual(['track:bass']);
        expect(validatePatchGraph(invalidRes.execution.patch)).toEqual([]);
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

    it('rejects global settings called inside a track without affecting sibling tracks', async () => {
        const registry = new SlotRegistry();

        await runSubprograms(
            ['$setTempo(120)', 'bass: $saw("c2")', 'lead: $sine("e4")'].join(
                '\n',
            ),
            registry,
        );

        const bad = await runSubprograms(
            [
                '$setTempo(120)',
                'bass: (() => { $setTempo(180); return $saw("d2") })()',
                'lead: $sine("g4")',
            ].join('\n'),
            registry,
        );
        expect(bad.status).toBe('ok');
        if (bad.status !== 'ok') return;
        expect(bad.diff.updatedSlots).toEqual(['track:lead']);
        expect(bad.diff.staleSlots).toEqual(['track:bass']);
        const clock = bad.execution.patch.modules.find(
            (m) => m.id === 'ROOT_CLOCK',
        );
        expect((clock?.params as { tempo?: number })?.tempo).toBe(120);
    });

    it('never transfers module state across different .sl2 tracks during similarity reconciliation', async () => {
        const registryA = new SlotRegistry();
        const registryB = new SlotRegistry();

        const first = await runSubprograms('bass: $saw("c2")', registryA);
        const second = await runSubprograms('lead: $saw("c2")', registryB);
        expect(first.status).toBe('ok');
        expect(second.status).toBe('ok');
        if (first.status !== 'ok' || second.status !== 'ok') return;

        const { moduleIdRemap } = reconcilePatchBySimilarity(
            second.execution.patch,
            first.execution.patch,
        );
        // `bass/$saw-1` must NEVER remap to `lead/$saw-1` across track boundaries!
        expect(moduleIdRemap['bass/$saw-1']).toBeUndefined();
    });

    it('clears all tracks cleanly when the buffer becomes empty instead of refusing', async () => {
        const registry = new SlotRegistry();
        await runSubprograms('bass: $saw("c2")', registry);

        const cleared = await runSubprograms('', registry);
        expect(cleared.status).toBe('ok');
        if (cleared.status !== 'ok') return;
        expect(cleared.partial).toBe(false);
        expect(cleared.diff.removedSlots).toEqual(['track:bass']);
        expect(registry.snapshots.size).toBe(0);
        expect(validatePatchGraph(cleared.execution.patch)).toEqual([]);
    });

    it('blocks a const tapping a brand-new Hole track and keeps modified const cones atomic with symbolic blockers', async () => {
        const registry = new SlotRegistry();
        await runSubprograms(
            ['const k = "c3"', 'lead: $saw(k)', 'bass: $saw("c2")'].join('\n'),
            registry,
        );

        // `lead` tries to send to brand-new broken `verb` while `const k` changes;
        // coupled Pass 3+4 must hold `k` and `lead` stale while `bass` updates,
        // and `const tap = verb` must be blocked instead of throwing ReferenceError.
        const res = await runSubprograms(
            [
                'const k = "d3"',
                'verb: $bus(',
                'const tap = verb',
                'lead: $saw(k).track({ sends: [verb, 2] })',
                'bass: $saw("g2")',
            ].join('\n'),
            registry,
        );
        expect(res.status).toBe('ok');
        if (res.status !== 'ok') return;
        expect(res.diff.updatedSlots).toEqual(['track:bass']);
        expect(res.diff.staleSlots).toContain('const:k');
        expect(res.diff.staleSlots).toContain('track:lead');
        expect(res.diff.holeSlots).toContain('const:tap');
        expect(validatePatchGraph(res.execution.patch)).toEqual([]);
    });

    it('remaps multiline callEndLines and vuMeter sourceLocations accurately during partial updates', async () => {
        const registry = new SlotRegistry();
        await runSubprograms(
            ['bass: $saw("c2")', 'lead: $sine(\n  "e4"\n)'].join('\n'),
            registry,
        );

        const partial = await runSubprograms(
            ['bass: $saw(', 'lead: $sine(\n  "g4"\n)'].join('\n'),
            registry,
        );
        expect(partial.status).toBe('ok');
        if (partial.status !== 'ok') return;
        const leadMeter = partial.execution.patch.vuMeters.find(
            (m) => m.key === 'lead',
        ) as { sourceLocation?: { line: number } } | undefined;
        expect(leadMeter?.sourceLocation?.line).toBe(2);
        const endLines = Object.values(partial.execution.callEndLines);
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
        expect(res.partial).toBe(false);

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

    it('Rust validatePatchGraph rejects split module ownership across slots', async () => {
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

        const errors = validatePatchGraph(corrupted);
        expect(errors.length).toBeGreaterThan(0);
        expect(errors.some((e) => e.field === 'slots')).toBe(true);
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
        expect(res.partial).toBe(false);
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

    it('remaps __argument_spans on partial runs and keeps inline UI aligned on valid partially-spliced slots (H14)', async () => {
        const registry = new SlotRegistry();

        const v1 = [
            'bass: $saw("c2").lpf(800)',
            'lead: $saw($`c4 e4 g4`)',
        ].join('\n');
        const init = await runSubprograms(v1, registry);
        expect(init.status).toBe('ok');

        // Partial run: `bass` is broken and shorter in editorSource than committed,
        // shifting `lead`'s pattern offsets; `__argument_spans` must remap to live offsets.
        const v2 = ['bass: $saw("c2").', 'lead: $saw($`c4 e4 b4`)'].join('\n');
        const partial = await runSubprograms(v2, registry);
        expect(partial.status).toBe('ok');
        if (partial.status !== 'ok') return;

        const cycleMod = partial.execution.patch.modules.find(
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
        const splicedRes = await executeSl2Subprograms(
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
        // stale `__argument_spans` are dropped while slider/VU/scope stay visible.
        const editorChangedPat =
            'kick: $tr808.kick($`x x x x`, { tone: 0.5, decay: 0.4 }).lpf($slider("cutoff", 1200, 100, 5000)).scope()';
        const patDiffRes = await executeSl2Subprograms(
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

    it('isolates runtime errors surfacing only in Step 2 instead of refusing the entire patch (M5)', async () => {
        const registry = new SlotRegistry();
        const v1 = [
            'const state = { ran: false }',
            'a: (() => { state.ran = true; return $saw("c2"); })()',
            'b: $sine("e4")',
            'c: $saw("g3")',
        ].join('\n');
        const init = await runSubprograms(v1, registry);
        expect(init.status).toBe('ok');

        // `a` has a syntax error, so Step 1 skips `a` (`state.ran` stays false)
        // and `b` succeeds in Step 1. In Step 2, retained `a` sets `state.ran = true`
        // so `b` throws ONLY in Step 2; Step 2 must isolate `b` so `c` updates!
        const v2 = [
            'const state = { ran: false }',
            'a: $saw("c2").',
            'b: (() => { if (state.ran) throw new Error("step2-only"); return $sine("g4"); })()',
            'c: $saw("a3")',
        ].join('\n');
        const res = await runSubprograms(v2, registry);
        expect(res.status).toBe('ok');
        if (res.status !== 'ok') return;
        expect(res.partial).toBe(true);
        expect(res.diff.updatedSlots).toContain('track:c');
        expect(res.diff.staleSlots).toContain('track:b');
        expect(res.diff.staleSlots).toContain('track:a');
        expect(validatePatchGraph(res.execution.patch)).toEqual([]);
    });

    it('attributes hoisted nested var modules, isolates enum/namespace errors, and tracks reassigned let fnEffects (H16 + L3)', async () => {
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

        // Runtime error inside `enum` isolates `const:Gain` + `track:keys` while `bass` updates
        const vEnumErr = v1
            .replace(
                'enum Gain { Lo = 1, Hi = 2 }',
                'enum Gain { Lo = 1, Hi = (() => { throw new Error("enum-boom") })() }',
            )
            .replace('bass: $sine("e4")', 'bass: $sine("g4")');
        const enumRes = await runSubprograms(vEnumErr, registry);
        expect(enumRes.status).toBe('ok');
        if (enumRes.status !== 'ok') return;
        expect(enumRes.diff.updatedSlots).toContain('track:bass');
        expect(enumRes.diff.staleSlots).toContain('const:Gain');
        expect(enumRes.diff.staleSlots).toContain('track:keys');
        expect(validatePatchGraph(enumRes.execution.patch)).toEqual([]);

        // Runtime error inside `namespace` isolates `const:N` + `track:keys` while `bass` updates
        const vNsErr = v1
            .replace(
                'namespace N { export const mul = 0.5 }',
                'namespace N { export const mul = 0.5; throw new Error("ns-boom") }',
            )
            .replace('bass: $sine("e4")', 'bass: $sine("a4")');
        const nsRes = await runSubprograms(vNsErr, registry);
        expect(nsRes.status).toBe('ok');
        if (nsRes.status !== 'ok') return;
        expect(nsRes.diff.updatedSlots).toContain('track:bass');
        expect(nsRes.diff.staleSlots).toContain('const:N');
        expect(nsRes.diff.staleSlots).toContain('track:keys');
        expect(validatePatchGraph(nsRes.execution.patch)).toEqual([]);

        // Runtime error inside reassigned `let bump = () => ...` isolates `track:keys` while `bass` updates
        const vBumpErr = v1
            .replace(
                'bump = () => { cfg.cutoff = 1200 }',
                'bump = () => { throw new Error("bump-boom"); cfg.cutoff = 1200 }',
            )
            .replace('bass: $sine("e4")', 'bass: $sine("b4")');
        const bumpRes = await runSubprograms(vBumpErr, registry);
        expect(bumpRes.status).toBe('ok');
        if (bumpRes.status !== 'ok') return;
        expect(bumpRes.diff.updatedSlots).toContain('track:bass');
        expect(bumpRes.diff.staleSlots).toContain('track:keys');
        expect(validatePatchGraph(bumpRes.execution.patch)).toEqual([]);
    });

    it('does not pin a deleted mutating statement whose target is read by live tracks and avoids order collisions (H16 + L4)', async () => {
        const registry = new SlotRegistry();
        const v1 = [
            'const cfg = { cutoff: 800 }',
            'cfg.cutoff = 1200',
            'keys: $saw("c3").lpf(cfg.cutoff)',
            'lead: $sine("e4").lpf(cfg.cutoff)',
        ].join('\n');
        const init = await runSubprograms(v1, registry);
        expect(init.status).toBe('ok');

        // Delete `cfg.cutoff = 1200`, break `keys`, and update `lead`.
        // `stmt:cfg` must NOT be pinned because its mutation would leak 1200 into live `lead`!
        const v2 = [
            'const cfg = { cutoff: 800 }',
            'keys: $saw(',
            'lead: $sine("g4").lpf(cfg.cutoff)',
        ].join('\n');
        const res = await runSubprograms(v2, registry);
        expect(res.status).toBe('ok');
        if (res.status !== 'ok') return;
        expect(res.diff.pinnedDeletedSlots).not.toContain('stmt:cfg');
        expect(res.diff.removedSlots).toContain('stmt:cfg');
        const leadLpf = res.execution.patch.modules.find((m) =>
            m.id.startsWith('lead/$lpf'),
        );
        expect(leadLpf?.params).toMatchObject({ cutoff: 800 });
        expect(validatePatchGraph(res.execution.patch)).toEqual([]);

        // Verify zero `order` collisions when a deleted upstream const is pinned
        // alongside newly inserted top-level slots (L4).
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
        const pinnedRes = await runSubprograms(
            [
                'const c = "g3"',
                'const b = "e4"',
                't1: $saw(a)',
                't2: $sine(b)',
                't3: $saw(c)',
            ].join('\n'),
            orderReg,
        );
        expect(pinnedRes.status).toBe('ok');
        if (pinnedRes.status !== 'ok') return;
        expect(pinnedRes.diff.pinnedDeletedSlots).toEqual(['const:a']);
        const orders = [...pinnedRes.nextCommitted.values()].map(
            (s) => s.order,
        );
        expect(new Set(orders).size).toBe(orders.length);
        expect(pinnedRes.nextCommitted.get('const:a')!.order).toBeLessThan(
            pinnedRes.nextCommitted.get('track:t1')!.order,
        );
        expect(validatePatchGraph(pinnedRes.execution.patch)).toEqual([]);
    });
});
