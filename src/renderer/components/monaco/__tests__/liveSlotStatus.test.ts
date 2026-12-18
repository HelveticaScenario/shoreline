import { describe, expect, it } from 'vitest';
import { computeLiveSlotVisuals } from '../liveSlotStatus';

describe('computeLiveSlotVisuals', () => {
    it('visualizes direct syntax breakage and transitive upstream breakage live before running', () => {
        const source = [
            'const scale = $saw(',
            'const melody = $`0 2 4`.scale(scale)',
            'lead: $saw(melody)',
            'kick: $tr808.kick($`x ~ x ~`)',
        ].join('\n');

        const visuals = computeLiveSlotVisuals(source, {
            committedSources: new Map(),
            isRunningBuffer: false,
            runtimeStatuses: new Map(),
        });

        expect(visuals.map((v) => [v.slotId, v.kind, v.inlineBadge])).toEqual([
            ['const:scale', 'broken', undefined],
            ['const:melody', 'transient_broken', 'blocked by const scale'],
            ['track:lead', 'transient_broken', 'blocked by const scale'],
        ]);
    });

    it('marks edited valid slots dirty while leaving unchanged committed slots clean', () => {
        const committed = new Map<string, string>([
            ['const:root', 'const root = "c2"'],
            ['track:bass', 'bass: $saw(root)'],
            ['track:lead', 'lead: $sine("e4")'],
        ]);
        const liveSource = [
            'const root = "c2"',
            'bass: $saw(root).lpf(600)',
            'lead: $sine("e4")',
            'hat: $noise()',
        ].join('\n');

        const visuals = computeLiveSlotVisuals(liveSource, {
            committedSources: committed,
            isRunningBuffer: true,
            runtimeStatuses: new Map(),
        });

        expect(visuals.map((v) => [v.slotId, v.kind])).toEqual([
            ['track:bass', 'dirty'],
            ['track:hat', 'dirty'],
        ]);
    });

    it('marks symbolic dependents of an uncommitted broken group/bus as transiently broken', () => {
        const source = [
            'drums: $group((mix) => mix.comp(',
            'kick$drums: $tr808.kick($`x ~ x ~`)',
        ].join('\n');

        const visuals = computeLiveSlotVisuals(source, {
            committedSources: new Map(),
            isRunningBuffer: false,
            runtimeStatuses: new Map(),
        });

        expect(visuals.map((v) => [v.slotId, v.kind, v.inlineBadge])).toEqual([
            ['track:drums', 'broken', undefined],
            ['track:kick', 'transient_broken', 'blocked by drums'],
        ]);
    });
});
