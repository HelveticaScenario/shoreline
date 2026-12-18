import { describe, expect, it } from 'vitest';
import {
    computeLiveBufferVisuals,
    computeLiveSlotVisuals,
} from '../liveSlotStatus';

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

    it('returns exact in-code dirty facet spans with distinct peer ownership', () => {
        const committed = new Map<string, string>([
            [
                'track:kick',
                'kick: $tr808.kick($`x ~ x ~`, { tone: 0.5 }).track({ gain: 4 })',
            ],
        ]);
        const live =
            '_kick: $tr808.kick($`x ~ x x`, { tone: 0.85 }).track({ gain: 4 })';

        const { dirtyFacets } = computeLiveBufferVisuals(live, {
            claims: {
                'track:kick::state': {
                    mode: 'auto',
                    peerId: 'peer-b',
                    since: 2,
                    slotId: 'track:kick::state',
                },
                'track:kick::tr808.kick.0': {
                    mode: 'auto',
                    peerId: 'peer-a',
                    since: 1,
                    slotId: 'track:kick::tr808.kick.0',
                },
                'track:kick::tr808.kick.tone': {
                    mode: 'auto',
                    peerId: 'peer-b',
                    since: 3,
                    slotId: 'track:kick::tr808.kick.tone',
                },
            },
            committedSources: committed,
            isRunningBuffer: true,
            peers: [
                { color: '#38bdf8', id: 'peer-a', name: 'Alex', role: 'host' },
                { color: '#fb923c', id: 'peer-b', name: 'Sam', role: 'guest' },
            ],
            runtimeStatuses: new Map(),
            selfId: 'peer-a',
        });

        expect(
            dirtyFacets.map((f) => ({
                facetId: f.facetId,
                isSelf: f.isSelf,
                ownerName: f.ownerName,
                text: live.slice(f.startColumn - 1, f.endColumn - 1),
            })),
        ).toEqual([
            {
                facetId: 'track:kick::state',
                isSelf: false,
                ownerName: 'Sam',
                text: '_kick',
            },
            {
                facetId: 'track:kick::tr808.kick.0',
                isSelf: true,
                ownerName: 'you',
                text: '$`x ~ x x`',
            },
            {
                facetId: 'track:kick::tr808.kick.tone',
                isSelf: false,
                ownerName: 'Sam',
                text: '0.85',
            },
        ]);
    });
});
