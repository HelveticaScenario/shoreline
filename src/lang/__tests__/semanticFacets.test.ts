import { describe, expect, it } from 'vitest';
import { GLOBALS } from '../../shared/dsl/globalDocs';
import { BUILTIN_CALL_PARAMS } from '../facets/params';
import {
    createFacetParamResolver,
    diffSlotFacets,
    facetCovers,
    facetsConflict,
    formatFacetLabel,
    parseDeclaration,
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
        expect(diff.map((f) => f.facetId)).toEqual([
            'track:kick::state',
            'track:kick::tr808.kick.0',
            'track:kick::tr808.kick.tone',
            'track:kick::lpf.0/slider.value',
        ]);
        expect(diff.map((f) => f.label)).toEqual([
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
            new Set(['track:kick::lpf.0/slider.value']),
        );
        expect(finalRes.changed).toBe(true);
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
        expect(diff.map((f) => f.facetId)).toEqual([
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
        expect(tailDiff.map((f) => f.facetId)).toEqual(['track:lead::track']);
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
        expect(diff.map((f) => f.facetId)).toEqual([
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
        expect(diff.map((f) => f.facetId)).toEqual([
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

    it('returns empty diff when only formatting or comments changed', () => {
        const committed = 'kick: $saw("c2").track({ gain: 4 })';
        const live = "kick: $saw('c2')\n  .track({ gain: 4 }) // note";
        const diff = diffSlotFacets(committed, live, 'track:kick');
        expect(diff).toEqual([]);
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
        expect(addDiff.map((f) => f.facetId)).toEqual([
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
        expect(remDiff.map((f) => f.facetId)).toEqual([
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

        // 3. Reordering chain steps (`.lpf(800).reverb(2)` -> `.reverb(4).lpf(800)`)
        //    is a facet beside the param edit made with it.
        const swapped = [
            "keys: $enosc('c', $enosc.scale.fifthsMinor, {",
            '  crossFm:2,',
            '  fold:8',
            '}).reverb(4).lpf(800)',
        ].join('\n');
        const swapDiff = diffSlotFacets(committed, swapped, 'track:keys');
        expect(swapDiff.map((f) => f.facetId)).toEqual([
            'track:keys::reverb.0',
            'track:keys::order',
        ]);
        const splice = (id: string) =>
            spliceSlotFacets(
                committed,
                swapped,
                'track:keys',
                new Set([`track:keys::${id}`]),
            ).sourceText;
        expect(splice('reverb.0')).toContain('}).lpf(800).reverb(4)');
        expect(splice('order')).toContain('}).reverb(2).lpf(800)');
    });

    it('reaches the live chain whichever order its facets apply in', () => {
        const chains = [
            'a: $saw(1).lpf(1).hpf(2).amp(3)._wet',
            'a: $saw(2).amp(3).hpf(2).lpf(4)._wet',
            'a: $saw(1).amp(3).fold(5).lpf(1)._dry',
            'a: $saw(1).reverb(1).hpf(2).lpf(1).amp(9)',
            'a: $saw(1).hpf(2).delay(1).reverb(2).lpf(1)',
            'a: $saw(1).lpf(1).amp(3).lpf(7).hpf(2)',
        ];
        // Applying one facet can split another, such as a replaced module, but
        // only so many times.
        const applyAll = (from: string, to: string, left = 12): void => {
            expect(left, `${from} -> ${to}`).toBeGreaterThan(0);
            const facets = diffSlotFacets(from, to, 'track:a');
            if (facets.length === 0) {
                expect(from).toBe(to);
            }
            for (const { facetId } of facets) {
                const next = spliceSlotFacets(
                    from,
                    to,
                    'track:a',
                    new Set([facetId]),
                );
                expect(next.changed, `${facetId}: ${from} -> ${to}`).toBe(true);
                applyAll(next.sourceText, to, left - 1);
            }
        };
        for (const from of chains) {
            for (const to of chains) {
                applyAll(from, to);
            }
        }
    });

    it('granularly handles source swaps, member tap swaps, duplicate modules, arrays, and binary routing', () => {
        // 1. Base generator swap while downstream `.reverb` param also changes
        const baseC = "keys: $enosc('c', $enosc.scale.fifthsMinor).reverb(2)";
        const baseL = "keys: $saw('c3').reverb(4)";
        const baseDiff = diffSlotFacets(baseC, baseL, 'track:keys');
        expect(baseDiff.map((f) => f.facetId)).toEqual([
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
        expect(tapDiff.map((f) => f.facetId)).toEqual([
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
        expect(dupDiff.map((f) => f.facetId)).toEqual(['track:keys::lpf@2']);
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
        expect(dupRemDiff.map((f) => f.facetId)).toEqual(['track:keys::lpf']);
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
        expect(mixDiff.map((f) => f.facetId)).toEqual([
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

        // 5. Same-operator binary routing (`$saw('c2') + $sine('g2')`) stays granular,
        //    while wrapping into a new binary operator falls back cleanly to `::body`.
        const binSameC = "bass: $saw('c2') + $sine('g2')";
        const binSameL = "bass: $saw('d2') + $sine('a2')";
        expect(
            diffSlotFacets(binSameC, binSameL, 'track:bass').map(
                (f) => f.facetId,
            ),
        ).toEqual(['track:bass::lhs/saw.0', 'track:bass::rhs/sine.0']);
        expect(
            spliceSlotFacets(
                binSameC,
                binSameL,
                'track:bass',
                new Set(['track:bass::rhs/sine.0']),
            ).sourceText,
        ).toBe("bass: $saw('c2') + $sine('a2')");

        const binWrapC = "bass: $saw('c2')";
        const binWrapL = "bass: $saw('d2') + $sine('g2')";
        expect(
            diffSlotFacets(binWrapC, binWrapL, 'track:bass').map(
                (f) => f.facetId,
            ),
        ).toEqual(['track:bass::body']);

        // 6. Editing the first of two identical duplicate modules must NOT invert pairing or emit bogus moves
        const sameDupC = "keys: $saw('c2').lpf(800).reverb(0.3).lpf(800)";
        const sameDupL = "keys: $saw('c2').lpf(600).reverb(0.3).lpf(800)";
        const sameDupDiff = diffSlotFacets(sameDupC, sameDupL, 'track:keys');
        expect(sameDupDiff.map((f) => f.facetId)).toEqual([
            'track:keys::lpf.0',
        ]);

        // 7. A move after a parenthesized receiver keeps the parentheses whole, whichever facets apply
        const parenC = "bass: ($saw('c2') + $sine('g2')).lpf(800).reverb(0.3)";
        const parenL = "bass: ($saw('c2') + $sine('g3')).reverb(0.3).lpf(800)";
        const parenDiff = diffSlotFacets(parenC, parenL, 'track:bass');
        expect(parenDiff.map((f) => f.facetId)).toEqual([
            'track:bass::base.rhs/sine.0',
            'track:bass::order',
        ]);
        expect(
            spliceSlotFacets(
                parenC,
                parenL,
                'track:bass',
                new Set(['track:bass::order']),
            ).sourceText,
        ).toBe("bass: ($saw('c2') + $sine('g2')).reverb(0.3).lpf(800)");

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
        expect(nonContig.sourceText).toBe(posC);
    });

    it('anchors removed object properties and removed track routing to zero-width non-overlapping spans (C5)', () => {
        // Removing the first object property anchors right after `{`, not across `{ ... }`
        const objFirstC = 'kick: $tr808.kick($`x`, { tone: 0.5, decay: 0.4 })';
        const objFirstL = 'kick: $tr808.kick($`x`, { decay: 0.9 })';
        const firstDiff = diffSlotFacets(objFirstC, objFirstL, 'track:kick');
        const removedTone = firstDiff.find(
            (f) => f.facetId === 'track:kick::tr808.kick.tone',
        );
        const modDecay = firstDiff.find(
            (f) => f.facetId === 'track:kick::tr808.kick.decay',
        );
        expect(removedTone?.kind).toBe('removed');
        expect(removedTone?.span.start).toBe(removedTone?.span.end);
        expect(removedTone?.span.start).toBe(objFirstL.indexOf('{') + 1);
        expect(removedTone!.span.end).toBeLessThan(modDecay!.span.start);

        // Removing a later object property anchors right after its nearest surviving preceding property
        const objLaterC = 'kick: $tr808.kick($`x`, { tone: 0.5, decay: 0.4 })';
        const objLaterL = 'kick: $tr808.kick($`x`, { tone: 0.8 })';
        const laterDiff = diffSlotFacets(objLaterC, objLaterL, 'track:kick');
        const modTone = laterDiff.find(
            (f) => f.facetId === 'track:kick::tr808.kick.tone',
        );
        const removedDecay = laterDiff.find(
            (f) => f.facetId === 'track:kick::tr808.kick.decay',
        );
        expect(removedDecay?.kind).toBe('removed');
        expect(removedDecay?.span.start).toBe(removedDecay?.span.end);
        expect(removedDecay?.span.start).toBe(
            objLaterL.indexOf('tone: 0.8') + 'tone: 0.8'.length,
        );
        expect(modTone!.span.end).toBe(removedDecay!.span.start);

        // Removing track routing `$2` while muting `_kick` anchors routing at `label.end..label.end`
        const routeC = 'kick$2: $saw("c2")';
        const routeL = '_kick: $saw("c2")';
        const routeDiff = diffSlotFacets(routeC, routeL, 'track:kick');
        const stateFacet = routeDiff.find(
            (f) => f.facetId === 'track:kick::state',
        );
        const routingFacet = routeDiff.find(
            (f) => f.facetId === 'track:kick::routing',
        );
        expect(stateFacet?.span).toEqual({ end: 5, start: 0 });
        expect(routingFacet?.kind).toBe('removed');
        expect(routingFacet?.span).toEqual({ end: 5, start: 5 });
    });

    it('falls back to whole-slot structural facet when VariableDeclaration kind, pattern, or type annotation changes (H10)', () => {
        const cases: Array<[string, string, string]> = [
            ['const x = $saw("c2")', 'let x = $saw("d2")', 'const:x'],
            [
                'const x = $saw("c2")',
                'const x: unknown = $saw("d2")',
                'const:x',
            ],
            ['const [a, b] = [1, 2]', 'const [a, b = 3] = [1, 2]', 'const:a,b'],
            ['const [a, b] = [1, 2]', 'const [a, ...b] = [1, 2]', 'const:a,b'],
        ];
        for (const [committed, live, slotId] of cases) {
            const diff = diffSlotFacets(committed, live, slotId);
            expect(diff.map((f) => f.facetId)).toEqual([slotId]);
            const spliced = spliceSlotFacets(
                committed,
                live,
                slotId,
                new Set([`${slotId}::saw.0`]),
            );
            expect(spliced.changed).toBe(false);
            expect(spliced.sourceText).toBe(committed);
        }

        // Identical header still diffs initializer granularly
        const sameHeader = diffSlotFacets(
            'const x: number = 1 + 2',
            'const x: number = 1 + 3',
            'const:x',
        );
        expect(sameHeader.map((f) => f.facetId)).toEqual(['const:x::rhs']);
    });

    it('preserves multiline array formatting when untouched and avoids duplication on prepend+edit (M13)', () => {
        const multiC = [
            'pad: $mix([',
            '  // bass voice',
            "  $saw('c3'),",
            "  $sine('g3'),",
            ']).track({ gain: 4 })',
        ].join('\n');
        const multiL = [
            'pad: $mix([',
            '  // bass voice',
            "  $saw('c3'),",
            "  $sine('g3'),",
            "  $tri('e4'),",
            ']).track({ gain: 2.5 })',
        ].join('\n');
        // Applying ONLY `.track({ gain })` leaves the multiline array + comment untouched!
        const onlyGain = spliceSlotFacets(
            multiC,
            multiL,
            'track:pad',
            new Set(['track:pad::track.gain']),
        );
        expect(onlyGain.changed).toBe(true);
        expect(onlyGain.sourceText).toBe(
            [
                'pad: $mix([',
                '  // bass voice',
                "  $saw('c3'),",
                "  $sine('g3'),",
                ']).track({ gain: 2.5 })',
            ].join('\n'),
        );

        // Prepending `$tri('e4')` while editing `$saw('c3') -> $saw('d3')` pairs `$saw` with `$saw`
        const prepC = "pad: $mix([$saw('c3'), $sine('g3')])";
        const prepL = "pad: $mix([$tri('e4'), $saw('d3'), $sine('g3')])";
        const prepDiff = diffSlotFacets(prepC, prepL, 'track:pad');
        expect(prepDiff.map((f) => f.facetId)).toEqual([
            'track:pad::mix.0.0',
            'track:pad::mix.0.1/saw.0',
        ]);
        const onlyPrepend = spliceSlotFacets(
            prepC,
            prepL,
            'track:pad',
            new Set(['track:pad::mix.0.0']),
        );
        expect(onlyPrepend.sourceText).toBe(
            "pad: $mix([$tri('e4'), $saw('c3'), $sine('g3')])",
        );
        const onlyEdit = spliceSlotFacets(
            prepC,
            prepL,
            'track:pad',
            new Set(['track:pad::mix.0.1/saw.0']),
        );
        expect(onlyEdit.sourceText).toBe(
            "pad: $mix([$saw('d3'), $sine('g3')])",
        );
    });

    it('handles comments and generic typeArguments before `(` in call arg splicing (M14)', () => {
        const commentC = 'lead: helper/* (note) */("c2")';
        const commentL = 'lead: helper/* (note) */("c2", 0.5)';
        const commentRes = spliceSlotFacets(
            commentC,
            commentL,
            'track:lead',
            new Set(['track:lead::helper.1']),
        );
        expect(commentRes.changed).toBe(true);
        expect(commentRes.sourceText).toBe(commentL);

        const genericC = 'lead: helper<() => void>("c2")';
        const genericL = 'lead: helper<() => void>("c2", 0.5)';
        const genericRes = spliceSlotFacets(
            genericC,
            genericL,
            'track:lead',
            new Set(['track:lead::helper.1']),
        );
        expect(genericRes.changed).toBe(true);
        expect(genericRes.sourceText).toBe(genericL);
    });

    it('rejects duplicate object keys in isSimpleObject (M15) and diffs BinaryExpressions inside objects (L22)', () => {
        // Duplicate key falls back to the object arg facet rather than corrupting output
        const dupObjC = 'kick: $tr808.kick($`x`, { tone: 0.5, tone: 0.7 })';
        const dupObjL = 'kick: $tr808.kick($`x`, { tone: 0.8 })';
        const dupObjDiff = diffSlotFacets(dupObjC, dupObjL, 'track:kick');
        expect(dupObjDiff.map((f) => f.facetId)).toEqual([
            'track:kick::tr808.kick.1',
        ]);

        // BinaryExpression inside object properties diffs granularly
        const binObjC =
            'kick: $tr808.kick($`x`, { tone: base + 0.1, decay: 0.4 })';
        const binObjL =
            'kick: $tr808.kick($`x`, { tone: base + 0.3, decay: 0.6 })';
        const binObjDiff = diffSlotFacets(binObjC, binObjL, 'track:kick');
        expect(binObjDiff.map((f) => f.facetId)).toEqual([
            'track:kick::tr808.kick.tone.rhs',
            'track:kick::tr808.kick.decay',
        ]);
        const onlyToneRhs = spliceSlotFacets(
            binObjC,
            binObjL,
            'track:kick',
            new Set(['track:kick::tr808.kick.tone.rhs']),
        );
        expect(onlyToneRhs.sourceText).toBe(
            'kick: $tr808.kick($`x`, { tone: base + 0.3, decay: 0.4 })',
        );

        // Shorthand property updated to BinaryExpression produces valid `key: expr`
        const shortC = 'kick: $tr808.kick($`x`, { tone, decay: 0.4 })';
        const shortL =
            'kick: $tr808.kick($`x`, { tone: base + 0.2, decay: 0.6 })';
        const onlyShort = spliceSlotFacets(
            shortC,
            shortL,
            'track:kick',
            new Set(['track:kick::tr808.kick.tone']),
        );
        expect(onlyShort.sourceText).toBe(
            'kick: $tr808.kick($`x`, { tone: base + 0.2, decay: 0.4 })',
        );
    });

    it('spans multiline removed chain steps across the whitespace/trivia gap (M16)', () => {
        const multiC = ["keys: $saw('c3')", '  .lpf(800)', '  .reverb(2)'].join(
            '\n',
        );
        const multiL = ["keys: $saw('c3')", '  .reverb(2)'].join('\n');
        const diff = diffSlotFacets(multiC, multiL, 'track:keys');
        const removedLpf = diff.find((f) => f.facetId === 'track:keys::lpf');
        expect(removedLpf?.kind).toBe('removed');
        expect(removedLpf?.span).toEqual({
            end: multiL.indexOf('.reverb'),
            start: multiL.indexOf(')') + 1,
        });
        expect(multiL.slice(removedLpf!.span.start, removedLpf!.span.end)).toBe(
            '\n  ',
        );
    });

    describe('algebraic splicing invariants (commutativity, idempotence, valid intermediates)', () => {
        const CASES: Array<{
            name: string;
            slotId: string;
            committed: string;
            live: string;
        }> = [
            {
                committed: [
                    "keys: $enosc('c', $enosc.scale.fifthsMinor, {",
                    '  crossFm: 2,',
                    '  fold: 8,',
                    '}).reverb(2).track({ gain: 4, pan: 0 })',
                ].join('\n'),
                live: [
                    "keys: $enosc('d', $enosc.scale.fifthsMinor, {",
                    '  crossFm: 3,',
                    '  fold: 9,',
                    '}).reverb(5).track({ gain: 3.5, pan: -0.3 })',
                ].join('\n'),
                name: 'multi-param $enosc + chain + .track()',
                slotId: 'track:keys',
            },
            {
                committed: "bass: $saw('c2').lpf(800).reverb(2)",
                live: "bass: $saw('d2', { detune: 0.1 }).lpf(1200, 2).reverb(4)",
                name: 'adding positional arg + adding trailing options object',
                slotId: 'track:bass',
            },
            {
                committed:
                    "bass: $saw('c2', { detune: 0.2 }).lpf(800, 1.5).reverb(2)",
                live: "bass: $saw('e2').lpf(400).reverb(5)",
                name: 'removing positional arg + removing trailing options object',
                slotId: 'track:bass',
            },
            {
                committed: "lead: $saw('c3').lpf(400).lpf(1200).reverb(2)",
                live: "lead: $saw('c3').lpf(600).reverb(4).delay(0.25)",
                name: 'duplicate chain modules: edit 1st, remove 2nd, edit reverb, append delay',
                slotId: 'track:lead',
            },
            {
                committed:
                    "chord: $mix([$sine('c4'), $sine('e4'), $sine('g4')]).reverb(2)",
                live: "chord: $mix([$sine('b3'), $sine('e4'), $sine('a4')]).reverb(4)",
                name: '$mix array element edits alongside outer chain edit',
                slotId: 'track:chord',
            },
            {
                committed: "bass: $saw('c2').lpf(400)",
                live: "_bass$drums: $saw('g1').lpf(800).reverb(3)",
                name: 'track label mute + group suffix + param + added chain',
                slotId: 'track:bass',
            },
            {
                committed:
                    'lead: $saw(seq := $`c3 e3 g3`).lpf(800).amp($perc(seq, { decay: 0.2 }))',
                live: 'lead: $saw(seq := $`c3 eb3 g3 bb3`).lpf(1400).amp($perc(seq, { decay: 0.5 }))',
                name: 'inline := binding pattern edit + lpf + downstream perc decay',
                slotId: 'track:lead',
            },
            {
                committed: "mix: $saw('c2').lpf(400) + $sine('c1').gain(2)",
                live: "mix: $saw('d2').lpf(900) + $sine('g1').gain(4)",
                name: 'binary expression with chained branches',
                slotId: 'track:mix',
            },
            {
                committed:
                    "pad: $saw('c3:m7').eq([{ freq: 200, gain: 0 }, { freq: 2000, gain: 0 }]).track({ sends: [[verb, 1]] })",
                live: "pad: $saw('d3:m7').eq([{ freq: 300, gain: 3 }, { freq: 4000, gain: -2 }]).track({ sends: [[verb, 4]] })",
                name: 'nested .eq array-of-objects + .track sends',
                slotId: 'track:pad',
            },
            {
                committed: 'arp: $saw($`${root} e3 g3`).lpf(600)',
                live: 'arp: $saw($`${root} g3 b3`).lpf(1200).reverb(3)',
                name: 'interpolated template pattern + cutoff + added reverb',
                slotId: 'track:arp',
            },
            {
                committed:
                    "keys: $saw('c3', { ...opts, gain, pan: 0 }).reverb(2)",
                live: "keys: $saw('c3', { ...opts, gain: 3, pan: -0.5 }).reverb(4)",
                name: 'spread + shorthand property to explicit value + reverb',
                slotId: 'track:keys',
            },
            {
                committed: "arp: $saw('c3')",
                live: "arp: $saw('d3').lpf(900).reverb(3)",
                name: 'two adjacent added chain methods + pitch edit',
                slotId: 'track:arp',
            },
            {
                committed: 'const env = $adsr(0.01, 0.2, 0.5, 0.4)',
                live: 'const env = $adsr(0.02, 0.5, 0.7, 0.8)',
                name: 'top-level const binding multi-arg edit',
                slotId: 'const:env',
            },
            {
                committed: "bass: $saw('c2').lpf(400).reverb(2)",
                live: "bass: $saw('c2').hpf(800).reverb(5)",
                name: 'in-place 1-to-1 chain method swap (.lpf -> .hpf) alongside reverb edit',
                slotId: 'track:bass',
            },
        ];

        function assertParsesCleanly(code: string, context: string) {
            const parsed = parseShoreline(code, {
                cache: false,
                recover: false,
            });
            expect(
                parsed.diagnostics,
                `parse error in ${context}: ${code}`,
            ).toEqual([]);
            expect(parsed.recovered, `recovered in ${context}: ${code}`).toBe(
                false,
            );
        }

        function permutations<T>(arr: readonly T[]): T[][] {
            if (arr.length <= 1) {
                return [[...arr]];
            }
            const out: T[][] = [];
            for (let i = 0; i < arr.length; i++) {
                const rest = [...arr.slice(0, i), ...arr.slice(i + 1)];
                for (const p of permutations(rest)) {
                    out.push([arr[i], ...p]);
                }
            }
            return out;
        }

        for (const tc of CASES) {
            it(`satisfies empty/full/idempotence/commutativity invariants: ${tc.name}`, () => {
                const initialDiff = diffSlotFacets(
                    tc.committed,
                    tc.live,
                    tc.slotId,
                );
                const allIds = initialDiff.map((f) => f.facetId);
                expect(allIds.length).toBeGreaterThanOrEqual(2);
                // Facet IDs must be unique within a single diff.
                expect(new Set(allIds).size).toBe(allIds.length);

                // 1. Empty selection -> no change, exact committed text
                const emptyRes = spliceSlotFacets(
                    tc.committed,
                    tc.live,
                    tc.slotId,
                    new Set(),
                );
                expect(emptyRes.changed).toBe(false);
                expect(emptyRes.sourceText).toBe(tc.committed);

                // 2. Full selection -> fullyApplied and semantically equal to live
                const fullRes = spliceSlotFacets(
                    tc.committed,
                    tc.live,
                    tc.slotId,
                    new Set(allIds),
                );
                expect(fullRes.changed).toBe(true);
                assertParsesCleanly(fullRes.sourceText, `${tc.name} (full)`);
                expect(
                    diffSlotFacets(fullRes.sourceText, tc.live, tc.slotId),
                ).toEqual([]);

                // 3. Partition into up to 3 disjoint buckets and test EVERY permutation
                const bucketCount = Math.min(3, allIds.length);
                const buckets: string[][] = Array.from(
                    { length: bucketCount },
                    () => [],
                );
                allIds.forEach((id, idx) => {
                    buckets[idx % bucketCount].push(id);
                });

                for (const order of permutations(buckets)) {
                    let cur = tc.committed;
                    for (let step = 0; step < order.length; step++) {
                        const sel = new Set(order[step]);
                        const res = spliceSlotFacets(
                            cur,
                            tc.live,
                            tc.slotId,
                            sel,
                        );
                        expect(res.changed).toBe(true);
                        assertParsesCleanly(
                            res.sourceText,
                            `${tc.name} step ${step}`,
                        );

                        // Idempotence: re-applying the same selection produces no change
                        const again = spliceSlotFacets(
                            res.sourceText,
                            tc.live,
                            tc.slotId,
                            sel,
                        );
                        expect(again.changed).toBe(false);

                        cur = res.sourceText;
                    }
                    // Final result after all subsets in ANY order matches live!
                    expect(diffSlotFacets(cur, tc.live, tc.slotId)).toEqual([]);
                }
            });
        }
    });

    it('resolves real positional argument names from schemas and built-in DSL functions', () => {
        const fakeSchemas = [
            {
                name: '$saw',
                positionalArgs: [{ name: 'freq' }],
            },
            {
                name: '$lpf',
                positionalArgs: [
                    { name: 'input' },
                    { name: 'cutoff' },
                    { name: 'resonance' },
                ],
            },
            {
                name: '$reverb',
                positionalArgs: [{ name: 'input' }, { name: 'mix' }],
            },
        ] as never;
        const resolver = createFacetParamResolver(fakeSchemas);

        // Chained methods offset by 1 (receiver is positionalArgs[0]);
        // direct calls ($saw, $slider) start at positionalArgs[0].
        const committed =
            "lead: $saw('c3').lpf($slider('Cutoff', 400, 100, 5000), 1).reverb(2)";
        const live =
            "lead: $saw('g3').lpf($slider('Cutoff', 1200, 100, 5000), 3).reverb(4)";

        const diff = diffSlotFacets(committed, live, 'track:lead', 0, resolver);
        expect(diff.map((f) => f.facetId)).toEqual([
            'track:lead::saw.freq',
            'track:lead::lpf.cutoff/slider.value',
            'track:lead::lpf.resonance',
            'track:lead::reverb.mix',
        ]);
        expect(diff.map((f) => formatFacetLabel(f.facetKey))).toEqual([
            'saw.freq',
            'slider.value',
            'lpf.resonance',
            'reverb.mix',
        ]);

        // Direct call $lpf(sig, cutoff, resonance) uses arg 1 = cutoff, arg 2 = resonance
        const directC = "lead: $lpf($saw('c3'), 400, 1)";
        const directL = "lead: $lpf($saw('c3'), 900, 2)";
        const directDiff = diffSlotFacets(
            directC,
            directL,
            'track:lead',
            0,
            resolver,
        );
        expect(directDiff.map((f) => f.facetId)).toEqual([
            'track:lead::lpf.cutoff',
            'track:lead::lpf.resonance',
        ]);

        // Selective splice using named facets works identically
        const spliced = spliceSlotFacets(
            committed,
            live,
            'track:lead',
            new Set(['track:lead::lpf.cutoff/slider.value']),
            resolver,
        );
        expect(spliced.changed).toBe(true);
        expect(spliced.sourceText).toBe(
            "lead: $saw('c3').lpf($slider('Cutoff', 1200, 100, 5000), 1).reverb(2)",
        );
    });
});

describe('semanticFacets edge cases', () => {
    it('reports a live slot that does not parse as one structural facet', () => {
        const diff = diffSlotFacets(
            "bass: $saw('c2')",
            "bass: $saw('c2').",
            'track:bass',
        );
        expect(diff.map((f) => f.facetId)).toEqual(['track:bass']);
    });

    it('keeps comments and line breaks between kept options', () => {
        const res = spliceSlotFacets(
            "x: $saw('c2', {a: 1, // keep\n b: 2})",
            "x: $saw('c2', {a: 1, // keep\n b: 3, c: 4})",
            'track:x',
            new Set(['track:x::saw']),
        );
        expect(res.sourceText).toBe(
            "x: $saw('c2', {a: 1, // keep\n b: 3, c: 4})",
        );
        const partial = spliceSlotFacets(
            "x: $saw('c2', {a: 1, // keep\n b: 2})",
            "x: $saw('c2', {a: 1, // keep\n b: 3, c: 4})",
            'track:x',
            new Set(['track:x::saw.c']),
        );
        expect(partial.sourceText).toBe(
            "x: $saw('c2', {a: 1, // keep\n b: 2, c: 4})",
        );
    });

    it("labels a control's value by the control's label", () => {
        const diff = diffSlotFacets(
            "x: $saw($toggleBtn('Drone', true))",
            "x: $saw($toggleBtn('Drone', false))",
            'track:x',
        );
        expect(diff.map((f) => f.label)).toEqual(['Drone']);
    });

    it('keys the arguments of global settings by their parameter names', () => {
        const diff = diffSlotFacets(
            '$setTimeSignature(3, 4)',
            '$setTimeSignature(5, 4)',
            'setting:$setTimeSignature',
        );
        expect(diff.map((f) => f.facetKey)).toEqual([
            'setTimeSignature.numerator',
        ]);
    });
});

describe('every change is a facet', () => {
    const facetsOf = (committed: string, live: string) =>
        diffSlotFacets(committed, live, 'track:x').map((f) => f.facetKey);
    const taking = (committed: string, live: string, key: string) =>
        spliceSlotFacets(
            committed,
            live,
            'track:x',
            new Set([`track:x::${key}`]),
        ).sourceText;

    it.each([
        ["x: $delay($saw('c2'), 1)", "x: delay($saw('c2'), 1)"],
        ['x: a.lpf(800)', 'x: a?.lpf(800)'],
    ])('takes the body for one no facet stands for: %s to %s', (from, to) => {
        expect(facetsOf(from, to)).toEqual(['body']);
        expect(taking(from, to, 'body')).toBe(to);
    });

    it.each([
        ["x: $saw('c2', { a: 1, b: 2 })", "x: $saw('c2', { b: 2, a: 1 })"],
        ["x: $saw('c2').lpf(8)", "x: ($saw('c2') as any).lpf(8)"],
    ])('finds none where the patch plays alike: %s and %s', (from, to) => {
        expect(facetsOf(from, to)).toEqual([]);
    });

    it('finds an element removed and one added in a list as long as before', () => {
        const [from, to] = ['x: $mix([a, b, c])', 'x: $mix([b, c, d])'];
        expect(facetsOf(from, to)).toHaveLength(2);
        const keys = facetsOf(from, to) as string[];
        expect(keys.map((key) => taking(from, to, key)).sort()).toEqual([
            'x: $mix([a, b, c, d])',
            'x: $mix([b, c])',
        ]);
    });

    it.each([
        ['x: (a + b).lpf(1).hpf(2)', 'x: (a + c).lpf(3).hpf(2)', 'lpf.0'],
        ['x: a + b', 'x: (a + b).lpf(3)', 'lpf'],
        ['x: a * b', 'x: a * (b + c)', 'rhs'],
    ])('keeps the parentheses of %s to %s', (from, to, key) => {
        expect(facetsOf(from, to)).toContain(key);
        expect(taking(from, to, key)).toBe(
            key === 'lpf.0' ? 'x: (a + b).lpf(3).hpf(2)' : to,
        );
    });
});

describe('BUILTIN_CALL_PARAMS', () => {
    it("names each global's parameters as its declaration does", () => {
        const declared = new Map<string, string[]>();
        for (const global of GLOBALS) {
            const { name, params } = parseDeclaration(global.declarations[0]);
            if (params.length > 0 && !params.some((p) => p.rest)) {
                declared.set(
                    name.replace(/^\$/, '') || '$',
                    params.map((p) => p.name),
                );
            }
        }
        for (const [name, params] of declared) {
            expect(BUILTIN_CALL_PARAMS[name], name).toEqual(params);
        }
    });
});
