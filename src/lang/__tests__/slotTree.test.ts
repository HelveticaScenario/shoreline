import { describe, expect, it } from 'vitest';
import {
    buildPatchDocumentTree,
    loweredToPatch,
    lowerSlotsForRuntime,
    parseShoreline,
} from '../index';

function treeOf(source: string) {
    const parsed = parseShoreline(source, { cache: false, dialect: 'sl2' });
    return buildPatchDocumentTree(parsed);
}

describe('buildPatchDocumentTree', () => {
    it('classifies top-level .sl2 slots and wires hard vs symbolic dependencies', () => {
        const src = [
            'type Pitch = string',
            '$setTempo(128)',
            'const scale: Pitch = "c3(min)"',
            'const melody = $`0 4 7`.scale(scale)',
            'verb: $bus((mix) => mix.plate())',
            'drums: $group((mix) => mix.comp({ sidechain: bass }))',
            'kick$drums: $tr909.kick($`0 0 0 0`)',
            'bass: $saw(melody).track({ sends: [verb, 2] })',
        ].join('\n');

        const tree = treeOf(src);
        expect(tree.slots.map((s) => [s.id, s.kind, s.validity])).toEqual([
            ['type:Pitch', 'type', 'valid'],
            ['setting:$setTempo', 'globalSetting', 'valid'],
            ['const:scale', 'const', 'valid'],
            ['const:melody', 'const', 'valid'],
            ['track:verb', 'bus', 'valid'],
            ['track:drums', 'group', 'valid'],
            ['track:kick', 'track', 'valid'],
            ['track:bass', 'track', 'valid'],
        ]);

        expect(tree.byId.get('const:scale')?.deps.types).toEqual([
            'type:Pitch',
        ]);
        expect(tree.byId.get('const:melody')?.deps.consts).toEqual([
            'const:scale',
        ]);
        expect(tree.byId.get('track:bass')?.deps.consts).toEqual([
            'const:melody',
        ]);
        expect(tree.byId.get('track:bass')?.deps.busSends).toEqual([
            'track:verb',
        ]);
        expect(tree.byId.get('track:kick')?.deps.groupParent).toBe(
            'track:drums',
        );
        expect(tree.byId.get('track:drums')?.deps.trackTaps).toEqual([
            'track:bass',
        ]);

        expect(tree.transitiveHardDependents('const:scale')).toEqual([
            'const:melody',
            'track:bass',
        ]);
        expect(tree.transitiveHardDependencies('track:bass')).toEqual([
            'const:scale',
            'const:melody',
        ]);
    });

    it('propagates upstream syntax errors through hard const dependencies while leaving unrelated tracks valid', () => {
        const src = [
            'const lfo = $sine(',
            'const cutoff = lfo.range(200, 2000)',
            'lead: $saw("c4").lpf(cutoff)',
            'bass: $saw("c2")',
        ].join('\n');

        const tree = treeOf(src);
        expect(tree.byId.get('const:lfo')?.validity).toBe('syntax_error');
        expect(tree.byId.get('const:cutoff')?.validity).toBe('upstream_error');
        expect(tree.byId.get('const:cutoff')?.upstreamBlockers).toEqual([
            'const:lfo',
        ]);
        expect(tree.byId.get('track:lead')?.validity).toBe('upstream_error');
        expect(tree.byId.get('track:lead')?.upstreamBlockers).toEqual([
            'const:lfo',
        ]);
        expect(tree.byId.get('track:bass')?.validity).toBe('valid');
    });

    it('isolates mid-edit dot/operator errors right above another column-0 track', () => {
        const dotCase = [
            'bass: $saw("c2").',
            'lead: $sine("e4")',
        ].join('\n');
        const dotTree = treeOf(dotCase);
        expect(dotTree.byId.get('track:bass')?.validity).toBe('syntax_error');
        expect(dotTree.byId.get('track:lead')?.validity).toBe('valid');

        const dotBeforeConst = [
            'bass: $saw("c2").',
            'const y = 1',
            'lead: $sine(y)',
        ].join('\n');
        const constTree = treeOf(dotBeforeConst);
        expect(constTree.byId.get('track:bass')?.validity).toBe('syntax_error');
        expect(constTree.byId.get('const:y')?.validity).toBe('valid');
        expect(constTree.byId.get('track:lead')?.validity).toBe('valid');

        const opCase = [
            'const freq = 440 +',
            'lead: $sine("e4")',
            'pad: $saw(freq)',
        ].join('\n');
        const opTree = treeOf(opCase);
        expect(opTree.byId.get('const:freq')?.validity).toBe('syntax_error');
        expect(opTree.byId.get('track:lead')?.validity).toBe('valid');
        expect(opTree.byId.get('track:pad')?.validity).toBe('upstream_error');
        expect(opTree.byId.get('track:pad')?.upstreamBlockers).toEqual([
            'const:freq',
        ]);
    });

    it('does not block tracks that symbolically tap a broken sibling track', () => {
        const src = [
            'kick: $tr909.kick(',
            'bass: $saw("c2").comp({ sidechain: kick })',
        ].join('\n');
        const tree = treeOf(src);
        expect(tree.byId.get('track:kick')?.validity).toBe('syntax_error');
        expect(tree.byId.get('track:bass')?.validity).toBe('valid');
        expect(tree.byId.get('track:bass')?.deps.trackTaps).toEqual([
            'track:kick',
        ]);
    });

    it('includes leading // @collapsed directives in fullSpan', () => {
        const src = [
            '// @collapsed',
            'bass: $saw("c2")',
        ].join('\n');
        const tree = treeOf(src);
        const bass = tree.byId.get('track:bass')!;
        expect(bass.fullSpan.start).toBe(0);
        expect(bass.span.start).toBe('// @collapsed\n'.length);
    });
});

describe('lowerSlotsForRuntime', () => {
    it('lowers only valid slots wrapped in __sl_slot and preserves SpanMap offsets back to source', () => {
        const src = [
            '$setTempo(128)',
            'const broken = $sine(',
            'const root = "c2"',
            'badLead: $saw(broken)',
            'bass: $saw(root).lpf(800)',
        ].join('\n');

        const tree = treeOf(src);
        const lowered = lowerSlotsForRuntime(tree);

        expect(lowered.emittedSlotIds).toEqual([
            'setting:$setTempo',
            'const:root',
            'track:bass',
        ]);
        expect(lowered.code).not.toContain('broken');
        expect(lowered.code).not.toContain('badLead');
        expect(lowered.code).toContain('__sl_slot("setting:$setTempo"');
        expect(lowered.code).toContain('__sl_slot("const:root"');
        expect(lowered.code).toContain('__sl_slot("track:bass"');
        expect(lowered.trackCallSpans).toHaveLength(1);
        expect(lowered.trackCallSpans[0].label.name).toBe('bass');

        // Verify SpanMap maps `$saw(root)` inside lowered code back to exact source offset.
        const sawInLowered = lowered.code.indexOf('$saw(root)');
        const sawInSource = src.indexOf('$saw(root)');
        expect(sawInLowered).toBeGreaterThan(-1);
        expect(
            loweredToPatch(
                lowered.spanMap,
                lowered.trackCallSpans,
                sawInLowered,
            ),
        ).toBe(sawInSource);
    });
});
