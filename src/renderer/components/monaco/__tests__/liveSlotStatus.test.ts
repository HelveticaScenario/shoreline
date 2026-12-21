import { describe, expect, it } from 'vitest';
import { dirtyHighlights } from '../dirtyHighlights';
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
        expect(dirtyHighlights(dirtyFacets, true)).toMatchObject([
            { group: 'orphaned' },
        ]);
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

describe('dirtyHighlights', () => {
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

    const groupOf = (
        overrides: Partial<LiveDirtyFacetVisual>,
        connected: boolean,
    ) => dirtyHighlights([facet(overrides)], connected)[0].group;

    it('tells whose edit each facet is', () => {
        const theirs = { isSelf: false, ownerPeerId: 'peer-b' };
        const nobody = { isSelf: false, ownerPeerId: null };
        expect(groupOf({}, true)).toBe('self');
        expect(groupOf(theirs, true)).toBe('other');
        expect(groupOf({ ...theirs, isOrphaned: true }, true)).toBe('orphaned');
        expect(groupOf(nobody, true)).toBe('unclaimed');
        expect(groupOf(nobody, false)).toBe('self');
    });

    it('covers the whole facet, and labels one removed from an empty range', () => {
        const highlights = dirtyHighlights(
            [
                facet({ endColumn: 13, endLine: 3 }),
                facet({
                    endColumn: 6,
                    endLine: 2,
                    kind: 'removed',
                    label: 'reverb',
                    startColumn: 6,
                    startLine: 2,
                }),
                facet({ endColumn: 9, kind: 'removed', startColumn: 6 }),
            ],
            true,
        );
        expect(highlights.map((h) => [h.range, h.removed])).toEqual([
            [
                {
                    endColumn: 13,
                    endLineNumber: 3,
                    startColumn: 1,
                    startLineNumber: 1,
                },
                null,
            ],
            [
                {
                    endColumn: 6,
                    endLineNumber: 2,
                    startColumn: 6,
                    startLineNumber: 2,
                },
                'reverb',
            ],
            [
                {
                    endColumn: 9,
                    endLineNumber: 1,
                    startColumn: 6,
                    startLineNumber: 1,
                },
                null,
            ],
        ]);
    });
});
