import { describe, expect, it } from 'vitest';
import {
    computeLiveBufferVisuals,
    computeLiveSlotVisuals,
    layoutDirtyHighlights,
    type LiveDirtyFacetVisual,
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

describe('layoutDirtyHighlights', () => {
    const facet = (
        overrides: Partial<LiveDirtyFacetVisual>,
    ): LiveDirtyFacetVisual => ({
        endColumn: 10,
        endLine: 1,
        facetId: 'track:a::x',
        isSelf: true,
        kind: 'modified',
        label: 'x',
        message: 'Unapplied x edit · you',
        ownerColor: null,
        ownerName: 'you',
        ownerPeerId: 'peer-a',
        slotId: 'track:a',
        startColumn: 1,
        startLine: 1,
        ...overrides,
    });

    it('merges horizontally touching same-group segments and keeps different-group segments separate', () => {
        const { segments } = layoutDirtyHighlights(
            [
                facet({
                    endColumn: 20,
                    facetId: 'track:arp::lpf',
                    message: 'Unapplied lpf edit · you',
                    startColumn: 11,
                }),
                facet({
                    endColumn: 30,
                    facetId: 'track:arp::reverb',
                    message: 'Unapplied reverb edit · you',
                    startColumn: 20,
                }),
                facet({
                    endColumn: 40,
                    facetId: 'track:arp::delay',
                    isSelf: false,
                    message: 'Unapplied delay edit · Sam',
                    ownerName: 'Sam',
                    ownerPeerId: 'peer-b',
                    startColumn: 30,
                }),
            ],
            1,
            () => 45,
            true,
        );

        expect(segments).toEqual([
            {
                endColumn: 30,
                flatBL: false,
                flatBR: false,
                flatTL: false,
                flatTR: false,
                group: 'self',
                line: 1,
                message:
                    'Unapplied lpf edit · you\nUnapplied reverb edit · you',
                startColumn: 11,
            },
            {
                endColumn: 40,
                flatBL: false,
                flatBR: false,
                flatTL: false,
                flatTR: false,
                group: 'other',
                line: 1,
                message: 'Unapplied delay edit · Sam',
                startColumn: 30,
            },
        ]);
    });

    it('expands multi-line spans with exact stepped corner flattening and skips empty interior lines', () => {
        // Line 1: len 18 (maxCol 19), Line 2: len 11 (maxCol 12), Line 3: len 12 (maxCol 13)
        const lineMax = [0, 19, 12, 13];
        const { segments } = layoutDirtyHighlights(
            [
                facet({
                    endColumn: 13,
                    endLine: 3,
                    facetId: 'track:pad',
                    kind: 'added',
                    message: 'New slot · you',
                    startColumn: 1,
                    startLine: 1,
                }),
            ],
            3,
            (line) => lineMax[line],
            true,
        );

        expect(segments).toEqual([
            // Line 1 [1..19] over Line 2 [1..12]: left edge straight (flatBL), right overhang rounded (!flatBR)
            {
                endColumn: 19,
                flatBL: true,
                flatBR: false,
                flatTL: false,
                flatTR: false,
                group: 'self',
                line: 1,
                message: 'New slot · you',
                startColumn: 1,
            },
            // Line 2 [1..12] between [1..19] and [1..13]: all 4 corners tucked/aligned
            {
                endColumn: 12,
                flatBL: true,
                flatBR: true,
                flatTL: true,
                flatTR: true,
                group: 'self',
                line: 2,
                message: 'New slot · you',
                startColumn: 1,
            },
            // Line 3 [1..13] under Line 2 [1..12]: left aligned (flatTL), right overhangs (!flatTR)
            {
                endColumn: 13,
                flatBL: false,
                flatBR: false,
                flatTL: true,
                flatTR: false,
                group: 'self',
                line: 3,
                message: 'New slot · you',
                startColumn: 1,
            },
        ]);

        // Empty interior line is skipped cleanly
        const withBlank = layoutDirtyHighlights(
            [
                facet({
                    endColumn: 10,
                    endLine: 3,
                    startColumn: 1,
                    startLine: 1,
                }),
            ],
            3,
            (line) => (line === 2 ? 1 : 12),
            false,
        );
        expect(withBlank.segments.map((s) => s.line)).toEqual([1, 3]);
    });

    it('flattens vertically touching same-group facets but never across different groups', () => {
        const { removedMarkers, segments } = layoutDirtyHighlights(
            [
                facet({
                    endColumn: 15,
                    endLine: 1,
                    startColumn: 3,
                    startLine: 1,
                }),
                facet({
                    endColumn: 10,
                    endLine: 2,
                    startColumn: 8,
                    startLine: 2,
                }),
                facet({
                    endColumn: 12,
                    endLine: 3,
                    isSelf: false,
                    ownerName: 'Sam',
                    ownerPeerId: 'peer-b',
                    startColumn: 5,
                    startLine: 3,
                }),
                facet({
                    endColumn: 6,
                    endLine: 2,
                    kind: 'removed',
                    label: 'reverb',
                    message: 'Removed reverb · you',
                    startColumn: 6,
                    startLine: 2,
                }),
            ],
            3,
            () => 20,
            true,
        );

        expect(removedMarkers).toHaveLength(1);
        expect(removedMarkers[0]).toMatchObject({
            column: 6,
            group: 'self',
            label: 'reverb',
            line: 2,
        });
        expect(segments).toEqual([
            // Line 1 (self) [3..15] over Line 2 (self) [8..10]: neither corner of line 1 is covered
            {
                endColumn: 15,
                flatBL: false,
                flatBR: false,
                flatTL: false,
                flatTR: false,
                group: 'self',
                line: 1,
                message: 'Unapplied x edit · you',
                startColumn: 3,
            },
            // Line 2 (self) [8..10] under Line 1 (self) [3..15]: both top corners flat; bottom NOT flat because line 3 is 'other'
            {
                endColumn: 10,
                flatBL: false,
                flatBR: false,
                flatTL: true,
                flatTR: true,
                group: 'self',
                line: 2,
                message: 'Unapplied x edit · you',
                startColumn: 8,
            },
            // Line 3 (other) [5..12]: unaffected by self above
            {
                endColumn: 12,
                flatBL: false,
                flatBR: false,
                flatTL: false,
                flatTR: false,
                group: 'other',
                line: 3,
                message: 'Unapplied x edit · you',
                startColumn: 5,
            },
        ]);
    });
});
