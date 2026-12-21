import { describe, expect, it } from 'vitest';
import { layoutDirtyHighlights } from '../dirtyHighlightLayout';
import {
    computeLiveBufferVisuals,
    type LiveDirtyFacetVisual,
} from '../liveSlotStatus';

describe('computeLiveBufferVisuals', () => {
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

        const visuals = computeLiveBufferVisuals(liveSource, {
            committedSources: committed,
            isRunningBuffer: true,
        });

        expect([...new Set(visuals.dirtyFacets.map((f) => f.slotId))]).toEqual([
            'track:bass',
            'track:hat',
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
                    peerId: 'peer-b',
                    slotId: 'track:kick::state',
                },
                'track:kick::tr808.kick.0': {
                    peerId: 'peer-a',
                    slotId: 'track:kick::tr808.kick.0',
                },
                'track:kick::tr808.kick.tone': {
                    peerId: 'peer-b',
                    slotId: 'track:kick::tr808.kick.tone',
                },
            },
            committedSources: committed,
            isRunningBuffer: true,
            peers: [
                { color: '#38bdf8', id: 'peer-a', name: 'Alex', role: 'host' },
                { color: '#fb923c', id: 'peer-b', name: 'Sam', role: 'guest' },
            ],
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

    it('marks an edit whose owner is not in the session as orphaned', () => {
        const { dirtyFacets } = computeLiveBufferVisuals("bass: $saw('d2')", {
            claims: {
                'track:bass::saw.0': {
                    peerId: 'peer-gone',
                    slotId: 'track:bass::saw.0',
                },
            },
            committedSources: new Map([['track:bass', "bass: $saw('c2')"]]),
            isRunningBuffer: true,
            peers: [
                { color: '#38bdf8', id: 'peer-a', name: 'Alex', role: 'host' },
            ],
            selfId: 'peer-a',
        });
        expect(dirtyFacets).toHaveLength(1);
        expect(dirtyFacets[0]).toMatchObject({
            isOrphaned: true,
            isSelf: false,
            ownerName: null,
        });
        expect(dirtyFacets[0].message).toMatch(/performer left the session$/);
        expect(
            layoutDirtyHighlights(dirtyFacets, 1, () => 80, true).segments,
        ).toMatchObject([{ group: 'orphaned' }]);
    });

    it('leaves a slot with a syntax error out of the dirty facets', () => {
        const committed = new Map<string, string>([
            ['track:good', "good: $saw('c2')"],
        ]);
        const live = [
            "good: $saw('c2')",
            'bad: $saw(',
            "peerNew: $sine('e4')",
        ].join('\n');

        const { dirtyFacets } = computeLiveBufferVisuals(live, {
            claims: {
                'track:peerNew': {
                    peerId: 'peer-b',
                    slotId: 'track:peerNew',
                },
            },
            committedSources: committed,
            isRunningBuffer: true,
            peers: [
                { color: '#38bdf8', id: 'peer-a', name: 'Alex', role: 'host' },
                { color: '#fb923c', id: 'peer-b', name: 'Sam', role: 'guest' },
            ],
            selfId: 'peer-a',
        });

        expect(dirtyFacets.map((f) => [f.slotId, f.kind, f.message])).toEqual([
            ['track:peerNew', 'added', 'New slot · Sam'],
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
        isOrphaned: false,
        isSelf: true,
        kind: 'modified',
        label: 'x',
        message: 'Unapplied x edit · you',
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
                group: 'self',
                line: 1,
                message:
                    'Unapplied lpf edit · you\nUnapplied reverb edit · you',
                startColumn: 11,
            },
            {
                endColumn: 40,
                group: 'other',
                line: 1,
                message: 'Unapplied delay edit · Sam',
                startColumn: 30,
            },
        ]);
    });

    it('expands multi-line spans into one segment per non-empty line and skips blank interior lines', () => {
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
            {
                endColumn: 19,
                group: 'self',
                line: 1,
                message: 'New slot · you',
                startColumn: 1,
            },
            {
                endColumn: 12,
                group: 'self',
                line: 2,
                message: 'New slot · you',
                startColumn: 1,
            },
            {
                endColumn: 13,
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

    it('separates zero-width removed markers from spanned highlights', () => {
        const { removedMarkers, segments } = layoutDirtyHighlights(
            [
                facet({
                    endColumn: 15,
                    endLine: 1,
                    startColumn: 3,
                    startLine: 1,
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
            2,
            () => 20,
            true,
        );

        expect(removedMarkers).toEqual([
            {
                column: 6,
                group: 'self',
                label: 'reverb',
                line: 2,
                message: 'Removed reverb · you',
            },
        ]);
        expect(segments).toEqual([
            {
                endColumn: 15,
                group: 'self',
                line: 1,
                message: 'Unapplied x edit · you',
                startColumn: 3,
            },
        ]);
    });
});
