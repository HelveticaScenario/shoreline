import { describe, expect, it } from 'vitest';
import {
    buildPatchDocumentTree,
    diffSlotFacets,
    extractSlotFacets,
    facetCovers,
    facetsConflict,
    findFacetAtOffset,
    parseFacetId,
    parseShoreline,
    spliceSlotFacets,
} from '../index';

describe('semanticFacets', () => {
    it('parses and compares facet hierarchy cleanly', () => {
        expect(parseFacetId('track:kick')).toEqual({
            facetKey: null,
            slotId: 'track:kick',
        });
        expect(parseFacetId('track:kick::tr808.kick.tone')).toEqual({
            facetKey: 'tr808.kick.tone',
            slotId: 'track:kick',
        });

        // Parent covers children
        expect(facetCovers('track:kick', 'track:kick::state')).toBe(true);
        expect(facetCovers('track:kick', 'track:kick::tr808.kick.tone')).toBe(
            true,
        );
        expect(
            facetCovers('track:kick::body', 'track:kick::tr808.kick.tone'),
        ).toBe(true);
        // Body does NOT cover label mute/solo state or routing
        expect(facetCovers('track:kick::body', 'track:kick::state')).toBe(
            false,
        );
        expect(facetCovers('track:kick::body', 'track:kick::routing')).toBe(
            false,
        );

        // Sibling facets do not conflict
        expect(
            facetsConflict('track:kick::state', 'track:kick::tr808.kick.tone'),
        ).toBe(false);
        expect(
            facetsConflict(
                'track:kick::tr808.kick.0',
                'track:kick::tr808.kick.tone',
            ),
        ).toBe(false);
        expect(facetsConflict('track:kick::body', 'track:kick::state')).toBe(
            false,
        );

        // Ancestor/descendant conflict
        expect(
            facetsConflict('track:kick', 'track:kick::tr808.kick.tone'),
        ).toBe(true);
        expect(
            facetsConflict('track:kick::eq.0', 'track:kick::eq.0.0.freq'),
        ).toBe(true);
    });

    it('diffs mute/solo, inline pattern, and module param independently on one track', () => {
        const committed = [
            'kick: $tr808.kick($`x ~ x ~`, { tone: 0.5, decay: 0.4 })',
            '  .lpf($slider("cutoff", 1200, 100, 5000))._12db',
            '  .track({ gain: 4 })',
        ].join('\n');
        const live = [
            '_kick: $tr808.kick($`x ~ x x`, { tone: 0.85, decay: 0.4 })',
            '  .lpf($slider("cutoff", 2400, 100, 5000))._12db',
            '  .track({ gain: 4 })',
        ].join('\n');

        const diff = diffSlotFacets(committed, live, 'track:kick');
        expect(diff.structural).toBe(false);
        expect(diff.facets.map((f) => f.facetId)).toEqual([
            'track:kick::state',
            'track:kick::tr808.kick.0',
            'track:kick::tr808.kick.tone',
            'track:kick::lpf.0/slider.1',
        ]);
        expect(diff.facets.map((f) => f.label)).toEqual([
            'mute',
            'pattern',
            'tone',
            'cutoff',
        ]);

        // Applying ONLY the pattern leaves mute, tone, and cutoff untouched!
        const onlyPattern = spliceSlotFacets(
            committed,
            live,
            'track:kick',
            new Set(['track:kick::tr808.kick.0']),
        );
        expect(onlyPattern.changed).toBe(true);
        expect(onlyPattern.fullyApplied).toBe(false);
        expect(onlyPattern.appliedFacetIds).toEqual([
            'track:kick::tr808.kick.0',
        ]);
        expect(onlyPattern.remainingFacetIds).toEqual([
            'track:kick::state',
            'track:kick::tr808.kick.tone',
            'track:kick::lpf.0/slider.1',
        ]);
        expect(onlyPattern.sourceText).toContain(
            'kick: $tr808.kick($`x ~ x x`, { tone: 0.5, decay: 0.4 })',
        );
        expect(onlyPattern.sourceText).toContain(
            '$slider("cutoff", 1200, 100, 5000)',
        );

        // Then applying mute + tone on top of the already-updated pattern
        const thenMuteAndTone = spliceSlotFacets(
            onlyPattern.sourceText,
            live,
            'track:kick',
            new Set(['track:kick::state', 'track:kick::tr808.kick.tone']),
        );
        expect(thenMuteAndTone.changed).toBe(true);
        expect(thenMuteAndTone.fullyApplied).toBe(false);
        expect(thenMuteAndTone.sourceText).toContain(
            '_kick: $tr808.kick($`x ~ x x`, { tone: 0.85, decay: 0.4 })',
        );
        expect(thenMuteAndTone.sourceText).toContain(
            '$slider("cutoff", 1200, 100, 5000)',
        );

        // Finally applying cutoff brings it to full parity with live
        const finalRes = spliceSlotFacets(
            thenMuteAndTone.sourceText,
            live,
            'track:kick',
            new Set(['track:kick::lpf.0/slider.1']),
        );
        expect(finalRes.changed).toBe(true);
        expect(finalRes.fullyApplied).toBe(true);
        expect(finalRes.sourceText).toBe(live);
    });

    it('handles .eq, .keyframes, added/removed options, and added/removed .track()', () => {
        const committed = [
            'pad: $saw("c3")',
            '  .eq([{ freq: 120, gain: 3, q: 1.2 }])',
            '  .keyframes([[0, 0], [4, 1]])',
            '  .track({ gain: 4 })',
        ].join('\n');
        const live = [
            'pad: $saw("c3")',
            '  .eq([{ freq: 240, gain: 3, q: 1.2 }])',
            '  .keyframes([[0, 0], [4, 0.5]])',
            '  .track({ gain: 4, pan: -0.3 })',
        ].join('\n');

        const diff = diffSlotFacets(committed, live, 'track:pad');
        expect(diff.facets.map((f) => f.facetId)).toEqual([
            'track:pad::eq.0.0.freq',
            'track:pad::keyframes.0.1.1',
            'track:pad::track.pan',
        ]);

        // Apply only the added `pan` property
        const spliced = spliceSlotFacets(
            committed,
            live,
            'track:pad',
            new Set(['track:pad::track.pan']),
        );
        expect(spliced.changed).toBe(true);
        expect(spliced.sourceText).toContain('.track({ gain: 4, pan: -0.3 })');
        expect(spliced.sourceText).toContain('freq: 120');
        expect(spliced.sourceText).toContain('[4, 1]');

        // Adding a `.track()` tail to a track that didn't have one
        const noTrack = 'lead: $saw("c4")';
        const withTrack = 'lead: $saw("c4").track({ gain: 3.5 })';
        const tailDiff = diffSlotFacets(noTrack, withTrack, 'track:lead');
        expect(tailDiff.facets.map((f) => f.facetId)).toEqual([
            'track:lead::track',
        ]);
        const tailSpliced = spliceSlotFacets(
            noTrack,
            withTrack,
            'track:lead',
            new Set(['track:lead::track']),
        );
        expect(tailSpliced.sourceText).toBe(withTrack);
    });

    it('keeps track mute/solo independent even when the track body is structurally rewritten', () => {
        const committed = 'bass: $saw("c2").lpf(800).track({ gain: 4 })';
        const live = '_bass: $square("c2").amp(0.5)';

        const diff = diffSlotFacets(committed, live, 'track:bass');
        expect(diff.structural).toBe(true);
        expect(diff.facets.map((f) => f.facetId)).toEqual([
            'track:bass::state',
            'track:bass::body',
        ]);

        // Peer B can apply ONLY mute without applying Peer A's body rewrite!
        const onlyMute = spliceSlotFacets(
            committed,
            live,
            'track:bass',
            new Set(['track:bass::state']),
        );
        expect(onlyMute.changed).toBe(true);
        expect(onlyMute.sourceText).toBe(
            '_bass: $saw("c2").lpf(800).track({ gain: 4 })',
        );
    });

    it('handles chained pattern output selectors like $`x ~ x ~`._gate', () => {
        const committed =
            'kick: $sampler(kickWav, $`x ~ x ~`._gate)\n  .track({ gain: 4 })';
        const live =
            'kick: $sampler(kickWav, $`x ~ x x`._gate)\n  .track({ gain: 2.5 })';

        const diff = diffSlotFacets(committed, live, 'track:kick');
        expect(diff.facets.map((f) => f.facetId)).toEqual([
            'track:kick::sampler.1/pattern',
            'track:kick::track.gain',
        ]);

        const onlyPat = spliceSlotFacets(
            committed,
            live,
            'track:kick',
            new Set(['track:kick::sampler.1/pattern']),
        );
        expect(onlyPat.sourceText).toBe(
            'kick: $sampler(kickWav, $`x ~ x x`._gate)\n  .track({ gain: 4 })',
        );
    });

    it('resolves findFacetAtOffset accurately across track label, pattern, and params', () => {
        const source =
            '_kick: $tr808.kick($`x ~ x ~`, { tone: 0.7 })\n  .track({ gain: 4 })';
        const tree = buildPatchDocumentTree(
            parseShoreline(source, { cache: false, recover: true }),
        );
        const slot = tree.byId.get('track:kick')!;
        expect(extractSlotFacets(slot).length).toBeGreaterThanOrEqual(4);

        expect(findFacetAtOffset(slot, 0)).toBe('track:kick::state');
        expect(findFacetAtOffset(slot, source.indexOf('x ~ x'))).toBe(
            'track:kick::tr808.kick.0',
        );
        expect(findFacetAtOffset(slot, source.indexOf('0.7'))).toBe(
            'track:kick::tr808.kick.tone',
        );
        expect(findFacetAtOffset(slot, source.indexOf('4'))).toBe(
            'track:kick::track.gain',
        );
    });

    it('returns empty diff when only formatting or comments changed', () => {
        const committed = 'kick: $saw("c2").track({ gain: 4 })';
        const live = "kick: $saw('c2')\n  .track({ gain: 4 }) // note";
        const diff = diffSlotFacets(committed, live, 'track:kick');
        expect(diff.facets).toEqual([]);
    });
});
