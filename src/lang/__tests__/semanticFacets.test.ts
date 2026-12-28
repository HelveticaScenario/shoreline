import type { ModuleSchema } from '@modular/core';
import schemas from '@modular/core/schemas.json';
import { describe, expect, it } from 'vitest';
import {
    createFacetParamResolver,
    diffSlot,
    diffSlotFacets,
    facetCovers,
    type FacetParamResolver,
    type SourceSpan,
} from '../index';

const resolver = createFacetParamResolver(schemas as unknown as ModuleSchema[]);

/** Each facet's ID, the committed code it changes and the live code it spans. */
function changesOf(
    committed: string,
    live: string,
    slotId: string,
    paramsOf?: FacetParamResolver,
): Array<[facetId: string, was: string | null, is: string]> {
    return diffSlotFacets(committed, live, slotId, 0, paramsOf).map(
        ({ committedSpan, committedText, facetId, span }) => {
            expect(
                committedSpan &&
                    committed.slice(committedSpan.start, committedSpan.end),
            ).toBe(committedText);
            return [facetId, committedText, live.slice(span.start, span.end)];
        },
    );
}

describe('semanticFacets', () => {
    it('tells which entries of an object are still there, and moved', () => {
        const [was, is] = [
            "x: $saw('c', { fm: 1, pw: 2, sync: 3 })",
            "x: $saw('c', { pw: 2, sync: 4, fm: 1, gate: 5 })",
        ];
        const { facets, shared } = diffSlot(was, is, 'track:x', 0, resolver);
        const told = shared.map(({ committedSpan, isMoved, span }) => [
            was.slice(committedSpan.start, committedSpan.end),
            is.slice(span.start, span.end),
            isMoved,
        ]);
        expect(told).toEqual([
            ['pw: 2', 'pw: 2', false],
            ['sync: 3', 'sync: 4', false],
            ['fm: 1', 'fm: 1', true],
        ]);
        expect(
            facets.map(({ facetKey, isEntry }) => [facetKey, isEntry]),
        ).toEqual([
            ['saw.sync', undefined],
            ['saw.gate', true],
        ]);
    });

    it('tells an entry that moved in a list on its own, or as one new order', () => {
        const [was, is] = ['x: $mix([a, b, c])', 'x: $mix([b, c, a])'];
        const labelsIn = (facets: ReturnType<typeof diffSlotFacets>) =>
            facets.map(({ kind, label }) => [kind, label]);
        expect(labelsIn(diffSlot(was, is, 'track:x').facets)).toEqual([
            ['removed', 'mix item'],
            ['added', 'mix item'],
        ]);
        expect(labelsIn(diffSlotFacets(was, is, 'track:x'))).toEqual([
            ['modified', 'mix item order'],
        ]);
    });

    it('tells which facets a claim covers', () => {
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

        // Nothing covers a facet beside it
        const TONE = 'track:kick::tr808.kick.tone';
        expect(facetCovers('track:kick::state', TONE)).toBe(false);
        expect(facetCovers('track:kick::tr808.kick.0', TONE)).toBe(false);
        expect(facetCovers(TONE, 'track:kick')).toBe(false);

        // A facet covers those inside it
        const EQ = 'track:kick::eq.0';
        expect(facetCovers(EQ, `${EQ}.0.freq`)).toBe(true);
        expect(facetCovers(`${EQ}.0.freq`, EQ)).toBe(false);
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

        expect(changesOf(committed, live, 'track:kick')).toEqual([
            ['track:kick::state', 'kick', '_kick'],
            ['track:kick::tr808.kick.0', '$`x ~ x ~`', '$`x ~ x x`'],
            ['track:kick::tr808.kick.tone', '0.5', '0.85'],
            ['track:kick::lpf.0/slider.value', '1200', '2400'],
        ]);
        const diff = diffSlotFacets(committed, live, 'track:kick');
        expect(diff.map((f) => f.label)).toEqual([
            'mute',
            'pattern',
            'kick.tone',
            'cutoff',
        ]);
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

        expect(changesOf(committed, live, 'track:pad')).toEqual([
            ['track:pad::eq.0.0.freq', '120', '240'],
            ['track:pad::keyframes.0.1.1', '1', '0.5'],
            ['track:pad::track.pan', null, 'pan: -0.3'],
        ]);

        // Adding a `.track()` tail to a track that has none
        expect(
            changesOf(
                'lead: $saw("c4")',
                'lead: $saw("c4").track({ gain: 3.5 })',
                'track:lead',
            ),
        ).toEqual([['track:lead::track', null, '.track({ gain: 3.5 })']]);
    });

    it('keeps track mute/solo independent even when the track body is structurally rewritten', () => {
        const committed = 'bass: $saw("c2").lpf(800).track({ gain: 4 })';
        const live = '_bass: $square("c2").amp(0.5)';

        expect(changesOf(committed, live, 'track:bass')).toEqual([
            ['track:bass::state', 'bass', '_bass'],
            [
                'track:bass::body',
                '$saw("c2").lpf(800).track({ gain: 4 })',
                '$square("c2").amp(0.5)',
            ],
        ]);
    });

    it('handles chained pattern output selectors like $`x ~ x ~`._gate', () => {
        const committed =
            'kick: $sampler(kickWav, $`x ~ x ~`._gate)\n  .track({ gain: 4 })';
        const live =
            'kick: $sampler(kickWav, $`x ~ x x`._gate)\n  .track({ gain: 2.5 })';

        expect(changesOf(committed, live, 'track:kick')).toEqual([
            ['track:kick::sampler.1/pattern', '$`x ~ x ~`', '$`x ~ x x`'],
            ['track:kick::track.gain', '4', '2.5'],
        ]);
    });

    it('returns empty diff when only formatting or comments changed', () => {
        const committed = 'kick: $saw("c2").track({ gain: 4 })';
        const live = "kick: $saw('c2')\n  .track({ gain: 4 }) // note";
        const diff = diffSlotFacets(committed, live, 'track:kick');
        expect(diff).toEqual([]);
    });

    it('granularly diffs added, removed, and reordered chain modules independently of param edits', () => {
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
        expect(changesOf(committed, withAdd, 'track:keys')).toEqual([
            ['track:keys::routing', null, '$2'],
            ['track:keys::enosc.crossFm', '2', '3'],
            ['track:keys::delay', null, '.delay(0.5)'],
        ]);

        // 2. Remove `.lpf(800)` + edit `.reverb(2) -> 4`
        const withRemove = [
            "keys: $enosc('c', $enosc.scale.fifthsMinor, {",
            '  crossFm:2,',
            '  fold:8',
            '}).reverb(4)',
        ].join('\n');
        expect(changesOf(committed, withRemove, 'track:keys')).toEqual([
            ['track:keys::reverb.0', '2', '4'],
            ['track:keys::lpf', '.lpf(800)', ''],
        ]);

        // 3. Reordering chain steps (`.lpf(800).reverb(2)` -> `.reverb(4).lpf(800)`)
        //    changes the routing of that stretch of the chain.
        const swapped = [
            "keys: $enosc('c', $enosc.scale.fifthsMinor, {",
            '  crossFm:2,',
            '  fold:8',
            '}).reverb(4).lpf(800)',
        ].join('\n');
        const swapDiff = diffSlotFacets(committed, swapped, 'track:keys');
        expect(swapDiff.map((f) => f.facetId)).toEqual(['track:keys::order']);
    });

    it.each([
        [
            'only the modules that a move passes',
            '.a(1).b(2).c(3).d(4)',
            '.a(9).c(3).b(2).d(8)',
            [
                ['x::a.0', '1', '9'],
                ['x::d.0', '4', '8'],
                ['x::order', '.b(2).c(3)', '.c(3).b(2)'],
            ],
        ],
        [
            'what is added, removed and changed in between',
            '.a(1).b(2).c(3)',
            '.c(9).e(5).a(1).b(2)',
            [['x::order', '.a(1).b(2).c(3)', '.c(9).e(5).a(1).b(2)']],
        ],
        [
            'two moves apart',
            '.a(1).b(2).c(3).d(4).e(5)',
            '.b(2).a(1).c(3).e(5).d(4)',
            [
                ['x::order', '.a(1).b(2)', '.b(2).a(1)'],
                ['x::order@2', '.d(4).e(5)', '.e(5).d(4)'],
            ],
        ],
        [
            'a module replaced and a tap put in beside it',
            '.a(1).b(2).c(3)',
            '.b(2).a(1).d(4)._out',
            [
                ['x::order', '.a(1).b(2)', '.b(2).a(1)'],
                ['x::d', '.c(3)', '.d(4)'],
                ['x::_out', null, '._out'],
            ],
        ],
    ])('tells a new order of modules by %s', (_, from, to, changes) => {
        expect(changesOf(`x: $f(0)${from}`, `x: $f(0)${to}`, 'x')).toEqual(
            changes,
        );
    });

    it('granularly handles source swaps, member tap swaps, duplicate modules, arrays, and binary routing', () => {
        // 1. Base generator swap while downstream `.reverb` param also changes
        const baseC = "keys: $enosc('c', $enosc.scale.fifthsMinor).reverb(2)";
        const baseL = "keys: $saw('c3').reverb(4)";
        expect(changesOf(baseC, baseL, 'track:keys')).toEqual([
            [
                'track:keys::base',
                "$enosc('c', $enosc.scale.fifthsMinor)",
                "$saw('c3')",
            ],
            ['track:keys::reverb.0', '2', '4'],
        ]);

        // 2. Member output tap swap `._wet` -> `._dry` independent of `.reverb` param
        const tapC = "keys: $saw('c3').reverb(2)._wet";
        const tapL = "keys: $saw('c3').reverb(4)._dry";
        expect(changesOf(tapC, tapL, 'track:keys')).toEqual([
            ['track:keys::reverb.0', '2', '4'],
            ['track:keys::tap', '._wet', '._dry'],
        ]);

        // 3. Duplicate module insertion/removal without key collision
        const dupC = "keys: $saw('c3').lpf(1200)";
        const dupL = "keys: $saw('c3').lpf(600).lpf(1200)";
        expect(changesOf(dupC, dupL, 'track:keys')).toEqual([
            ['track:keys::lpf@2', null, '.lpf(600)'],
        ]);
        // Deleting the FIRST duplicate `.lpf(800)` keeps `.lpf(1200)` aligned!
        const dupRemC = "keys: $saw('c3').lpf(800).lpf(1200)";
        const dupRemL = "keys: $saw('c3').lpf(1200)";
        expect(changesOf(dupRemC, dupRemL, 'track:keys')).toEqual([
            ['track:keys::lpf', '.lpf(800)', ''],
        ]);

        // 4. Array LCS (add element while another peer edits existing element)
        const mixC = "pad: $mix([$saw('c3'), $sine('g3')])";
        const mixL = "pad: $mix([$saw('d3'), $sine('g3'), $tri('e4')])";
        expect(changesOf(mixC, mixL, 'track:pad')).toEqual([
            ['track:pad::mix.0.0/saw.0', "'c3'", "'d3'"],
            ['track:pad::mix.0.2', null, "$tri('e4')"],
        ]);

        // 5. Same-operator binary routing (`$saw('c2') + $sine('g2')`) stays granular,
        //    while wrapping into a new binary operator falls back cleanly to `::body`.
        const binSameC = "bass: $saw('c2') + $sine('g2')";
        const binSameL = "bass: $saw('d2') + $sine('a2')";
        expect(changesOf(binSameC, binSameL, 'track:bass')).toEqual([
            ['track:bass::lhs/saw.0', "'c2'", "'d2'"],
            ['track:bass::rhs/sine.0', "'g2'", "'a2'"],
        ]);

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
        expect(changesOf(sameDupC, sameDupL, 'track:keys')).toEqual([
            ['track:keys::lpf.0', '800', '600'],
        ]);

        // 7. Parenthesized receivers fall back cleanly to `::body`, whose span holds both parentheses
        const parenC = "bass: ($saw('c2') + $sine('g2')).lpf(800).reverb(0.3)";
        const parenL = "bass: ($saw('c2') + $sine('g2')).reverb(0.3).lpf(800)";
        expect(changesOf(parenC, parenL, 'track:bass')).toEqual([
            [
                'track:bass::order',
                '.lpf(800).reverb(0.3)',
                '.reverb(0.3).lpf(800)',
            ],
        ]);

        // 8. Each added positional argument is its own facet, keyed by its position
        const posC = "bass: $saw('c2', 0.5)";
        const posL = "bass: $saw('c2', 0.5, 1, 2)";
        expect(changesOf(posC, posL, 'track:bass')).toEqual([
            ['track:bass::saw.2', null, '1'],
            ['track:bass::saw.3', null, '2'],
        ]);
    });

    it('anchors removed object properties and removed track routing to zero-width non-overlapping spans', () => {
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

    it('falls back to whole-slot structural facet when VariableDeclaration kind, pattern, or type annotation changes', () => {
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
            expect(changesOf(committed, live, slotId)).toEqual([
                [slotId, committed, live],
            ]);
        }

        // Identical header still diffs initializer granularly
        const sameHeader = diffSlotFacets(
            'const x: number = 1 + 2',
            'const x: number = 1 + 3',
            'const:x',
        );
        expect(sameHeader.map((f) => f.facetId)).toEqual(['const:x::rhs']);
    });

    it('keeps comments and trailing commas out of array facets and pairs elements by shape on prepend+edit', () => {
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
        expect(changesOf(multiC, multiL, 'track:pad')).toEqual([
            ['track:pad::mix.0.2', null, "$tri('e4')"],
            ['track:pad::track.gain', '4', '2.5'],
        ]);

        // Prepending `$tri('e4')` while editing `$saw('c3') -> $saw('d3')` pairs `$saw` with `$saw`
        const prepC = "pad: $mix([$saw('c3'), $sine('g3')])";
        const prepL = "pad: $mix([$tri('e4'), $saw('d3'), $sine('g3')])";
        expect(changesOf(prepC, prepL, 'track:pad')).toEqual([
            ['track:pad::mix.0.0', null, "$tri('e4')"],
            ['track:pad::mix.0.1/saw.0', "'c3'", "'d3'"],
        ]);
    });

    it('finds an added argument after comments and generic typeArguments before `(`', () => {
        const commentC = 'lead: helper/* (note) */("c2")';
        const commentL = 'lead: helper/* (note) */("c2", 0.5)';
        expect(changesOf(commentC, commentL, 'track:lead')).toEqual([
            ['track:lead::helper.1', null, '0.5'],
        ]);

        const genericC = 'lead: helper<() => void>("c2")';
        const genericL = 'lead: helper<() => void>("c2", 0.5)';
        expect(changesOf(genericC, genericL, 'track:lead')).toEqual([
            ['track:lead::helper.1', null, '0.5'],
        ]);
    });

    it('takes an object with duplicate keys whole and diffs BinaryExpressions inside objects', () => {
        // A duplicate key makes the object arg one facet
        const dupObjC = 'kick: $tr808.kick($`x`, { tone: 0.5, tone: 0.7 })';
        const dupObjL = 'kick: $tr808.kick($`x`, { tone: 0.8 })';
        expect(changesOf(dupObjC, dupObjL, 'track:kick')).toEqual([
            [
                'track:kick::tr808.kick.1',
                '{ tone: 0.5, tone: 0.7 }',
                '{ tone: 0.8 }',
            ],
        ]);

        // BinaryExpression inside object properties diffs granularly
        const binObjC =
            'kick: $tr808.kick($`x`, { tone: base + 0.1, decay: 0.4 })';
        const binObjL =
            'kick: $tr808.kick($`x`, { tone: base + 0.3, decay: 0.6 })';
        expect(changesOf(binObjC, binObjL, 'track:kick')).toEqual([
            ['track:kick::tr808.kick.tone.rhs', '0.1', '0.3'],
            ['track:kick::tr808.kick.decay', '0.4', '0.6'],
        ]);

        // A shorthand property's facet is its value, which is also its name
        const shortC = 'kick: $tr808.kick($`x`, { tone, decay: 0.4 })';
        const shortL =
            'kick: $tr808.kick($`x`, { tone: base + 0.2, decay: 0.6 })';
        expect(changesOf(shortC, shortL, 'track:kick')).toEqual([
            ['track:kick::tr808.kick.tone', 'tone', 'base + 0.2'],
            ['track:kick::tr808.kick.decay', '0.4', '0.6'],
        ]);
    });

    it('spans multiline removed chain steps across the whitespace/trivia gap', () => {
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

    describe('facets are independent and stand for the whole difference', () => {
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

        /** `text` without `spans`, whitespace and commas. */
        function without(text: string, spans: readonly SourceSpan[]): string {
            return spans
                .toSorted((a, b) => b.start - a.start)
                .reduce(
                    (rest, { end, start }) =>
                        rest.slice(0, start) + rest.slice(end),
                    text,
                )
                .replace(/[\s,]/g, '');
        }

        function expectDisjoint(spans: readonly SourceSpan[]): void {
            const sorted = spans.toSorted(
                (a, b) => a.start - b.start || a.end - b.end,
            );
            sorted.slice(1).forEach(({ start }, i) => {
                expect(start).toBeGreaterThanOrEqual(sorted[i].end);
            });
        }

        const BOTH_WAYS = CASES.flatMap(({ committed, live, name, slotId }) => [
            { from: committed, name, slotId, to: live },
            { from: live, name: `${name}, undone`, slotId, to: committed },
        ]);
        it.each(BOTH_WAYS)('$name', ({ from, slotId, to }) => {
            const facets = diffSlotFacets(from, to, slotId);
            const ids = facets.map((f) => f.facetId);
            expect(ids.length).toBeGreaterThanOrEqual(2);

            // No claim on one facet reaches another.
            for (const id of ids) {
                expect(facetCovers(slotId, id)).toBe(true);
                expect(ids.filter((other) => facetCovers(id, other))).toEqual([
                    id,
                ]);
            }

            const spans = facets.map((f) => f.span);
            const committedSpans = facets.flatMap((f) => f.committedSpan ?? []);
            expectDisjoint(spans);
            expectDisjoint(committedSpans);
            expect(without(to, spans)).toBe(without(from, committedSpans));

            expect(diffSlotFacets(to, to, slotId)).toEqual([]);
        });
    });

    it('resolves real positional argument names from schemas and built-in DSL functions', () => {
        // Chained methods offset by 1 (receiver is positionalArgs[0]);
        // direct calls ($saw, $slider) start at positionalArgs[0].
        const committed =
            "lead: $saw('c3').lpf($slider('Cutoff', 400, 100, 5000), 1).reverb(2)";
        const live =
            "lead: $saw('g3').lpf($slider('Cutoff', 1200, 100, 5000), 3).reverb(4)";

        expect(changesOf(committed, live, 'track:lead', resolver)).toEqual([
            ['track:lead::saw.freq', "'c3'", "'g3'"],
            ['track:lead::lpf.cutoff/slider.value', '400', '1200'],
            ['track:lead::lpf.resonance', '1', '3'],
            ['track:lead::reverb.amount', '2', '4'],
        ]);
        const diff = diffSlotFacets(committed, live, 'track:lead', 0, resolver);
        expect(diff.map(({ label }) => label)).toEqual([
            'saw.freq',
            'Cutoff',
            'lpf.resonance',
            'reverb.amount',
        ]);

        // Direct call $lpf(sig, cutoff, resonance) uses arg 1 = cutoff, arg 2 = resonance
        const directC = "lead: $lpf($saw('c3'), 400, 1)";
        const directL = "lead: $lpf($saw('c3'), 900, 2)";
        expect(changesOf(directC, directL, 'track:lead', resolver)).toEqual([
            ['track:lead::lpf.cutoff', '400', '900'],
            ['track:lead::lpf.resonance', '1', '2'],
        ]);
    });
});

describe('the label of an edit', () => {
    const labelsOf = (from: string, was: string, is: string) => {
        expect(from.split(was)).toHaveLength(2);
        const to = from.replace(was, () => is);
        return diffSlotFacets(from, to, 'track:x', 0, resolver).map(
            ({ label }) => label,
        );
    };

    const EGRET = [
        'x: $sampler(egretWav, 1, { mode: `loop` })',
        '  .amp(',
        '    $clock._barTrigger',
        '      .clockDivider(5)',
        '      .coinFlip(2.59)',
        '      .sah($clock._beatTrigger),',
        '  )',
        '  .amp($adsr($trackTap(`egret`).active.scope(), { attack: 2 }))',
        '  .track({ gain: 4.96 })',
    ].join('\n');

    it.each([
        ['egretWav', 'birdWav', 'sampler.wav'],
        [', 1,', ', 2,', 'sampler.gate'],
        ['clockDivider(5)', 'clockDivider(3)', 'clockDivider.division'],
        ['2.59', '3', 'coinFlip.probability'],
        ['.sah($clock._beatTrigger)', '.sah(1)', 'sah.trigger'],
        ['`egret`', '`heron`', 'trackTap.name'],
        [', { attack: 2 }', '', 'adsr.config'],
        ['4.96', '4', 'track.gain'],
    ])('names what %s to %s changes', (was, is, label) => {
        expect(labelsOf(EGRET, was, is)).toEqual([label]);
    });

    it.each([
        ['x: $input.lpf(400)', '400', '500', 'lpf.cutoff'],
        ["x: $saw('c2').mi.sixOp(1)", '(1)', '(2)', 'sixOp.voice'],
        ["x: $saw('c2').tr808.kick({ tone: 1 })", '1', '2', 'kick.tone'],
        ["x: $`c3`.scale('c(min)')", 'min', 'maj', 'scale.scale'],
        ['x: $v.osc(4).scale(2)', '2', '3', 'scale.zoom'],
        ['x: $v.osc(4).toCV().range(0, 5)', '0', '1', 'range.outMin'],
        ["x: $v.video('a').audio.range(0, 5)", '0', '1', 'range.outMin'],
        ["x: $v.video('a')._playhead.range(0, 5)", '0', '1', 'range.outMin'],
        ['x: $v.toCV(a).range(0, 2)', '2', '3', 'range.outMax'],
        ['x: $scopeXY(a).range(1, 2)', '2', '3', 'range.max'],
        ['x: $v.time.range(0, 1)', '0', '0.5', 'range.min'],
        ['x: $v.time.hsv(1)', '1', '2', 'hsv.saturation'],
        ['x: trail.read({ zoom: 1 }).scale(2)', '2', '3', 'scale.zoom'],
        ['x: $v.buffer().write(pen)', 'pen', 'ink', 'write.signal'],
        ["x: $`0`.trans('0 2')", '0 2', '0 3', 'trans.rhs'],
        ["x: $`0`.trans.in('0 2')", '0 2', '0 3', 'in.rhs'],
        ['x: $`0`.shift(2)', '2', '3', 'shift.volts'],
        ["x: $`0`.shift.out('0 2')", '0 2', '0 3', 'out.volts'],
        ['x: pen.hsv(1).write(trails)', 'trails', 'echo', 'write.buffer'],
        ["x: $`0`.trans.out('4').range(1, 5)", '5', '6', 'range.outMax'],
        ["x: $`0`.trans.mix('4')", '4', '5', 'mix.rhs'],
        ['x: pen.mix(film, 0.5)', '0.5', '1', 'mix.amount'],
        ['x: $phase.fold(1)', '1', '2', 'fold.amount'],
        ['x: $saw($bars(1 / 8))', '8', '16', 'bars.bars'],
        ['x: $adsr(a, { attack: 1 * 2 })', '2', '3', 'adsr.attack'],
        ['x: $saw([1, 2 * 3])', '3', '4', 'saw.freq item'],
        ['x: a.scope({ range: [-5, 5] })', ', 5', ', 1', 'scope.range item'],
        ['x: $eq(a, { bands: [{ freq: 1 }] })', '1', '2', 'bands.freq'],
        ['x: $mix([a, b])', 'a, b', 'b, a', 'mix.inputs order'],
        ['x = { base: 440, top: 880 }', '440', '441', 'base'],
        ['x: [{ tap: 3 }]', '3', '4', 'tap'],
        ['x: $saw(1)', 'saw', 'sine', 'sine'],
        ['x: $saw(1)', '$saw(1)', '$lpf($saw(1), 2)', 'lpf'],
        ["x: $enosc.scale.custom('0', 1)", '1', '2', 'custom.repeatsOctave'],
        ['x = $cycle(a, { lanes: 2 })', '2', '3', 'cycle.lanes'],
        // A name of the patch's is what a method that only one kind has says.
        ['x: pic.hsv(1).scale(2)', '2', '3', 'scale.zoom'],
        ['x: pic.scale(2).out()', '2', '3', 'scale.zoom'],
        ['x: lfo.range(0, 1).lpf(2)', '0', '3', 'range.outMin'],
        ['x: osc.lpf(400).range(1, 5)', '(1', '(2', 'range.outMin'],
        ['x: osc._gate.range(0, 5)', '0', '1', 'range.outMin'],
        ['x: $saw(lead._pitch)', 'lead', 'pad', 'saw.freq'],
        ['x: $adsr($clock._beatTrigger)', 'clock', 'input', 'adsr.gate'],
    ])('names the argument in %s', (from, was, is, label) => {
        expect(labelsOf(from, was, is)).toEqual([label]);
    });

    it.each([
        ['S_a:', 'S__a:', 'mute'],
        ['S__a:', '_a:', 'solo'],
        ['S__a:', 'S_a:', 'mute'],
        ['a:', 'S__a:', 'mute/solo'],
        ['S_a:', 'a:', 'solo'],
    ])('says what of a track %s to %s changes', (was, is, what) => {
        const [from, to] = [was, is].map((name) => `${name} $saw(1)`);
        expect(
            diffSlotFacets(from, to, 'track:a').map(({ label }) => label),
        ).toEqual([what]);
    });

    it.each([
        // While a method is typed over another, only that one is an edit.
        [
            '$clock._barTrigger.clockDivider(5).sah(2)',
            '.clockDivider(5)',
            '.clock(5)',
        ],
        ['$input.lpf(400).reverb(2)', '.lpf(400)', '.l(400)'],
        ['$v.time.add(1).scale(2)', '.add(1)', '.ad(1)'],
        ['$saw(1).mi.chorus(1).lpf(2)', '.mi.chorus(1)', '.mi.ch(1)'],
        ['$tr808.kick(1).lpf(2)', '$tr808.kick(1)', '$tr808.kic(1)'],
        ['$v.osc(1).scale(2)', '$v.osc(1)', '$v.os(1)'],
    ])('takes a half-typed name in %s for one edit', (from, was, is) => {
        const to = from.replace(was, () => is);
        expect(
            changesOf(`x: ${from}`, `x: ${to}`, 'track:x', resolver),
        ).toEqual([[expect.any(String), was, is]]);
    });

    it.each([
        ['x: $c($sine(1), 2)', '2', '3', 'c argument'],
        ['x: $c($sine(1), 2)', ', 2', '', 'c argument'],
        ['x: key(2)', '2', '3', 'key argument'],
        ['x: a.track({ sends: [b, 2] })', '2', '3', 'track.sends item'],
        ['x: a.track({ sends: [b, c] })', ', c', '', 'track.sends item'],
        ['x: a.track({ sends: [b] })', 'b', 'b, c', 'track.sends item'],
        ['x: [1, 2]', '2', '3', 'item'],
        ['x: [[1, 2]]', '2', '3', 'item'],
        ['x: a.lpf(1)', 'a', 'b', 'source'],
        ['x: a', 'a', 'b', 'source'],
        ['x: a * 2', '2', '3', 'source'],
        ['x: (a * 2).lpf(1)', '2', '3', 'source'],
        ['x: saw(1, 2)', '2', '3', 'saw argument'],
        ['x: a.lpf(Math.exp(1))', 'exp(1)', 'exp(2)', 'exp argument'],
        ['x: $saw(1).lpf(1)', '$saw(1)', 'b', 'source'],
        // The two kinds of signal each have their own `scale` and `range`, and
        // a video signal and a buffer their own `write`.
        ['x: trails.write(pen)', 'pen', 'ink', 'write argument'],
        ['x: pic.scale(2)', '2', '3', 'scale argument'],
        ['x: pic.range(0, 1)', '0', '0.5', 'range argument'],
        ['x: voice(1).scale(2)', '2', '3', 'scale argument'],
        ["x: $cycle('c2 '.repeat(4))", '4', '5', 'repeat argument'],
        ['x: $cycle(line.repeat(4))', '4', '5', 'repeat argument'],
    ])('says what has no name in %s without a number', (...edit) => {
        const [from, was, is, label] = edit;
        expect(labelsOf(from, was, is)).toEqual([label]);
    });
});

describe('semanticFacets edge cases', () => {
    it('reports a live slot that does not parse as one structural facet', () => {
        const committed = "bass: $saw('c2')";
        const live = "bass: $saw('c2').";
        expect(changesOf(committed, live, 'track:bass')).toEqual([
            ['track:bass', committed, live],
        ]);
        expect(
            diffSlotFacets(committed, live, 'track:bass').map((f) => f.kind),
        ).toEqual(['structural']);
    });

    it.each([
        ['x: $f(1)', 'x: $f(1, (a + b))', null, '(a + b)'],
        ['x: $f([1])', 'x: $f([1, (a + b)])', null, '(a + b)'],
        ['x: (a + b).lpf(1)', 'x: ($saw(1)).lpf(1)', '(a + b)', '($saw(1))'],
    ])(
        'keeps parentheses with what is in them: %s, %s',
        (from, to, was, is) => {
            expect(changesOf(from, to, 'track:x')).toEqual([
                [expect.any(String), was, is],
            ]);
        },
    );

    it('leaves comments and line breaks between kept options out of their facets', () => {
        const changes = changesOf(
            "x: $saw('c2', {a: 1, // keep\n b: 2})",
            "x: $saw('c2', {a: 1, // keep\n b: 3, c: 4})",
            'track:x',
        );
        expect(changes).toEqual([
            ['track:x::saw.b', '2', '3'],
            ['track:x::saw.c', null, 'c: 4'],
        ]);
        // A claim on the module covers each of its options.
        for (const [facetId] of changes) {
            expect(facetCovers('track:x::saw', facetId)).toBe(true);
        }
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
        changesOf(committed, live, 'track:x');

    it.each([
        ["x: $delay($saw('c2'), 1)", "x: delay($saw('c2'), 1)"],
        ['x: a.lpf(800)', 'x: a?.lpf(800)'],
        ['x += a', 'x -= a'],
        ['x[0] = a', 'x[1] = a'],
    ])('takes the body for one no facet stands for: %s to %s', (from, to) => {
        expect(facetsOf(from, to)).toEqual([
            ['track:x::body', from.replace('x: ', ''), to.replace('x: ', '')],
        ]);
    });

    it.each([
        ["x: $saw('c2', { a: 1, b: 2 })", "x: $saw('c2', { b: 2, a: 1 })"],
        ["x: $saw('c2').lpf(8)", "x: ($saw('c2') as any).lpf(8)"],
    ])('finds none where the patch plays alike: %s and %s', (from, to) => {
        expect(facetsOf(from, to)).toEqual([]);
    });

    it('finds an element removed and one added in a list as long as before', () => {
        expect(facetsOf('x: $mix([a, b, c])', 'x: $mix([b, c, d])')).toEqual([
            ['track:x::mix.0.-0', 'a', ''],
            ['track:x::mix.0.2', null, 'd'],
        ]);
    });

    it.each([
        ['x: $mix([, b, c])', [['track:x::mix.0.-0', 'a', '']]],
        ['x: $mix([a, , c])', [['track:x::mix.0.-1', 'b', '']]],
        [
            'x: $mix([, , c])',
            [
                ['track:x::mix.0.-0', 'a', ''],
                ['track:x::mix.0.-1', 'b', ''],
            ],
        ],
        [
            'x: $mix([a, , d])',
            [
                ['track:x::mix.0.-1', 'b', ''],
                ['track:x::mix.0.2', 'c', 'd'],
            ],
        ],
    ])(
        'finds an element removed where only its comma is left: %s',
        (to, changes) => {
            expect(facetsOf('x: $mix([a, b, c])', to)).toEqual(changes);
        },
    );

    it('tells a comma that nothing is before yet as an element that is added', () => {
        expect(facetsOf('x: $mix([a, b])', 'x: $mix([a, d, , c])')).toEqual([
            ['track:x::mix.0.1', 'b', 'd'],
            ['track:x::mix.0.2', null, ','],
            ['track:x::mix.0.3', null, 'c'],
        ]);
    });

    it.each([
        [
            'x: (a + b).lpf(1).hpf(2)',
            'x: (a + c).lpf(3).hpf(2)',
            [
                ['track:x::base.rhs', 'b', 'c'],
                ['track:x::lpf.0', '1', '3'],
            ],
        ],
        ['x: a + b', 'x: (a + b).lpf(3)', [['track:x::lpf', null, '.lpf(3)']]],
        ['x: a * b', 'x: a * (b + c)', [['track:x::rhs', 'b', 'b + c']]],
    ])('leaves the parentheses of %s to %s out', (from, to, changes) => {
        expect(facetsOf(from, to)).toEqual(changes);
    });
});
