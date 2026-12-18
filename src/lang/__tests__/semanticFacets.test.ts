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

    it('granularly diffs and splices added, removed, and reordered chain modules independently of param edits', () => {
        const committed = [
            "keys: $enosc('c', $enosc.scale.fifthsMinor, {",
            '  crossFm:2,',
            '  fold:8',
            '}).lpf(800).reverb(2)',
        ].join('\n');

        // 1. Add `.delay(0.5)` mid-chain + edit `crossFm:2 -> 3` + change routing `keys$2:`
        const withAdd = [
            "keys$2: $enosc('c', $enosc.scale.fifthsMinor, {",
            '  crossFm:3,',
            '  fold:8',
            '}).lpf(800).delay(0.5).reverb(2)',
        ].join('\n');
        const addDiff = diffSlotFacets(committed, withAdd, 'track:keys');
        expect(addDiff.structural).toBe(false);
        expect(addDiff.facets.map((f) => f.facetId)).toEqual([
            'track:keys::routing',
            'track:keys::enosc.crossFm',
            'track:keys::delay',
        ]);
        // Apply ONLY added `.delay(0.5)` -> keeps `keys:` and `crossFm:2`!
        const onlyDelay = spliceSlotFacets(
            committed,
            withAdd,
            'track:keys',
            new Set(['track:keys::delay']),
        );
        expect(onlyDelay.changed).toBe(true);
        expect(onlyDelay.sourceText).toContain('keys: $enosc');
        expect(onlyDelay.sourceText).toContain('crossFm:2');
        expect(onlyDelay.sourceText).toContain(
            '.lpf(800).delay(0.5).reverb(2)',
        );

        // 2. Remove `.lpf(800)` + edit `.reverb(2) -> 4`
        const withRemove = [
            "keys: $enosc('c', $enosc.scale.fifthsMinor, {",
            '  crossFm:2,',
            '  fold:8',
            '}).reverb(4)',
        ].join('\n');
        const remDiff = diffSlotFacets(committed, withRemove, 'track:keys');
        expect(remDiff.facets.map((f) => f.facetId)).toEqual([
            'track:keys::reverb.0',
            'track:keys::lpf',
        ]);
        // Apply ONLY `.reverb(4)` -> keeps `.lpf(800)`!
        const onlyRev = spliceSlotFacets(
            committed,
            withRemove,
            'track:keys',
            new Set(['track:keys::reverb.0']),
        );
        expect(onlyRev.sourceText).toContain('.lpf(800).reverb(4)');
        // Apply ONLY removing `.lpf(800)` -> keeps `.reverb(2)`!
        const onlyDelLpf = spliceSlotFacets(
            committed,
            withRemove,
            'track:keys',
            new Set(['track:keys::lpf']),
        );
        expect(onlyDelLpf.sourceText).not.toContain('.lpf');
        expect(onlyDelLpf.sourceText).toContain('}).reverb(2)');

        // 3. Swap `.lpf(800).reverb(2)` -> `.reverb(4).lpf(800)` (move + param edit!)
        const swapped = [
            "keys: $enosc('c', $enosc.scale.fifthsMinor, {",
            '  crossFm:2,',
            '  fold:8',
            '}).reverb(4).lpf(800)',
        ].join('\n');
        const swapDiff = diffSlotFacets(committed, swapped, 'track:keys');
        expect(swapDiff.facets.map((f) => f.facetId)).toEqual([
            'track:keys::reverb.0',
            'track:keys::order.lpf',
        ]);
        // Apply ONLY param edit `reverb.0` -> committed order with `4`!
        const paramOnly = spliceSlotFacets(
            committed,
            swapped,
            'track:keys',
            new Set(['track:keys::reverb.0']),
        );
        expect(paramOnly.sourceText).toContain('.lpf(800).reverb(4)');
        // Apply ONLY reorder `order.lpf` -> new order with committed `2`!
        const orderOnly = spliceSlotFacets(
            committed,
            swapped,
            'track:keys',
            new Set(['track:keys::order.lpf']),
        );
        expect(orderOnly.sourceText).toContain('.reverb(2).lpf(800)');
    });

    it('granularly handles source swaps, member tap swaps, duplicate modules, arrays, and binary routing', () => {
        // 1. Base generator swap while downstream `.reverb` param also changes
        const baseC = "keys: $enosc('c', $enosc.scale.fifthsMinor).reverb(2)";
        const baseL = "keys: $saw('c3').reverb(4)";
        const baseDiff = diffSlotFacets(baseC, baseL, 'track:keys');
        expect(baseDiff.facets.map((f) => f.facetId)).toEqual([
            'track:keys::base',
            'track:keys::reverb.0',
        ]);
        expect(
            spliceSlotFacets(
                baseC,
                baseL,
                'track:keys',
                new Set(['track:keys::base']),
            ).sourceText,
        ).toBe("keys: $saw('c3').reverb(2)");

        // 2. Member output tap swap `._wet` -> `._dry` independent of `.reverb` param
        const tapC = "keys: $saw('c3').reverb(2)._wet";
        const tapL = "keys: $saw('c3').reverb(4)._dry";
        const tapDiff = diffSlotFacets(tapC, tapL, 'track:keys');
        expect(tapDiff.facets.map((f) => f.facetId)).toEqual([
            'track:keys::reverb.0',
            'track:keys::tap',
        ]);
        expect(
            spliceSlotFacets(
                tapC,
                tapL,
                'track:keys',
                new Set(['track:keys::tap']),
            ).sourceText,
        ).toBe("keys: $saw('c3').reverb(2)._dry");

        // 3. Duplicate module insertion/removal without key collision
        const dupC = "keys: $saw('c3').lpf(1200)";
        const dupL = "keys: $saw('c3').lpf(600).lpf(1200)";
        const dupDiff = diffSlotFacets(dupC, dupL, 'track:keys');
        expect(dupDiff.facets.map((f) => f.facetId)).toEqual([
            'track:keys::lpf@2',
        ]);
        expect(
            spliceSlotFacets(
                dupC,
                dupL,
                'track:keys',
                new Set(['track:keys::lpf@2']),
            ).sourceText,
        ).toBe("keys: $saw('c3').lpf(600).lpf(1200)");
        // Deleting the FIRST duplicate `.lpf(800)` keeps `.lpf(1200)` aligned!
        const dupRemC = "keys: $saw('c3').lpf(800).lpf(1200)";
        const dupRemL = "keys: $saw('c3').lpf(1200)";
        const dupRemDiff = diffSlotFacets(dupRemC, dupRemL, 'track:keys');
        expect(dupRemDiff.facets.map((f) => f.facetId)).toEqual([
            'track:keys::lpf',
        ]);
        expect(
            spliceSlotFacets(
                dupRemC,
                dupRemL,
                'track:keys',
                new Set(['track:keys::lpf']),
            ).sourceText,
        ).toBe("keys: $saw('c3').lpf(1200)");

        // 4. Array LCS (add element while another peer edits existing element)
        const mixC = "pad: $mix([$saw('c3'), $sine('g3')])";
        const mixL = "pad: $mix([$saw('d3'), $sine('g3'), $tri('e4')])";
        const mixDiff = diffSlotFacets(mixC, mixL, 'track:pad');
        expect(mixDiff.facets.map((f) => f.facetId)).toEqual([
            'track:pad::mix.0.0/saw.0',
            'track:pad::mix.0.2',
        ]);
        expect(
            spliceSlotFacets(
                mixC,
                mixL,
                'track:pad',
                new Set(['track:pad::mix.0.2']),
            ).sourceText,
        ).toBe("pad: $mix([$saw('c3'), $sine('g3'), $tri('e4')])");

        // 5. Binary routing expression (`$saw('c2') + $sine('g2')`) and wrapping
        const binC = "bass: $saw('c2')";
        const binL = "bass: $saw('d2') + $sine('g2')";
        const binDiff = diffSlotFacets(binC, binL, 'track:bass');
        expect(binDiff.facets.map((f) => f.facetId)).toEqual([
            'track:bass::saw.0',
            'track:bass::op',
        ]);
        expect(
            spliceSlotFacets(
                binC,
                binL,
                'track:bass',
                new Set(['track:bass::op']),
            ).sourceText,
        ).toBe("bass: $saw('c2') + $sine('g2')");

        // 6. Editing the first of two identical duplicate modules must NOT invert pairing or emit bogus moves
        const sameDupC = "keys: $saw('c2').lpf(800).reverb(0.3).lpf(800)";
        const sameDupL = "keys: $saw('c2').lpf(600).reverb(0.3).lpf(800)";
        const sameDupDiff = diffSlotFacets(sameDupC, sameDupL, 'track:keys');
        expect(sameDupDiff.facets.map((f) => f.facetId)).toEqual([
            'track:keys::lpf.0',
        ]);

        // 7. Parenthesized receivers must fall back cleanly to `::body` rather than slicing unbalanced `)`
        const parenC = "bass: ($saw('c2') + $sine('g2')).lpf(800).reverb(0.3)";
        const parenL = "bass: ($saw('c2') + $sine('g2')).reverb(0.3).lpf(800)";
        const parenDiff = diffSlotFacets(parenC, parenL, 'track:bass');
        expect(parenDiff.facets.map((f) => f.facetId)).toEqual([
            'track:bass::body',
        ]);

        // 8. Non-contiguous positional argument addition must NOT shift arg 3 into parameter slot 2
        const posC = "bass: $saw('c2', 0.5)";
        const posL = "bass: $saw('c2', 0.5, 1, 2)";
        const nonContig = spliceSlotFacets(
            posC,
            posL,
            'track:bass',
            new Set(['track:bass::saw.3']),
        );
        expect(nonContig.changed).toBe(false);
        expect(nonContig.fullyApplied).toBe(false);
        expect(nonContig.sourceText).toBe(posC);
    });
});
