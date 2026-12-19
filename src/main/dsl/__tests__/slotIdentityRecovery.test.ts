import { buildPatchDocumentTree, parseShoreline } from '@shoreline/lang';
import { describe, expect, it } from 'vitest';
import { SlotRegistry } from '../slotRegistry';

function treeOf(source: string) {
    return buildPatchDocumentTree(parseShoreline(source, { cache: false }));
}

/** A registry holding `source` as its last good run. */
function committed(source: string): SlotRegistry {
    const registry = new SlotRegistry();
    const plan = registry.planMerge(treeOf(source));
    expect(plan.isComplete).toBe(true);
    registry.commit(plan.nextCommitted);
    return registry;
}

describe('slots whose text stops parsing mid-edit', () => {
    it('hold a half-typed global setting at its last good value', () => {
        const registry = committed(
            ['$setTempo(120)', "bass: $saw('c2')"].join('\n'),
        );
        const plan = registry.planMerge(
            treeOf(['$setTempo(12', "bass: $saw('c2')"].join('\n')),
        );
        expect(plan.diff.removedSlots).toEqual([]);
        expect(plan.diff.staleSlots).toEqual(['setting:$setTempo']);
        expect(plan.nextCommitted.get('setting:$setTempo')?.sourceText).toBe(
            '$setTempo(120)',
        );
    });

    it('hold a half-typed statement, and the statements after it keep their IDs', () => {
        const registry = committed(
            [
                'const cfg = { a: 1, b: 2 }',
                'cfg.a = 1',
                'cfg.b = 2',
                'x: $saw(cfg.b)',
            ].join('\n'),
        );
        const plan = registry.planMerge(
            treeOf(
                [
                    'const cfg = { a: 1, b: 2 }',
                    'cfg.a = (',
                    'cfg.b = 2',
                    'x: $saw(cfg.b)',
                ].join('\n'),
            ),
        );
        expect(plan.diff.removedSlots).toEqual([]);
        expect(plan.diff.updatedSlots).toEqual([]);
        expect(plan.diff.staleSlots).toEqual(['stmt:cfg']);
        expect(plan.nextCommitted.get('stmt:cfg')?.sourceText).toBe(
            'cfg.a = 1',
        );
        expect(plan.nextCommitted.get('stmt:cfg#1')?.sourceText).toBe(
            'cfg.b = 2',
        );
    });

    it('keep a statement ID when a statement with another key is added above it', () => {
        const before = treeOf(['let n = 1', 'n += 1', 'x: $saw(n)'].join('\n'));
        const after = treeOf(
            ['let n = 1', 'let m = 2', 'm += 1', 'n += 1', 'x: $saw(n)'].join(
                '\n',
            ),
        );
        const idOf = (tree: typeof before, text: string) =>
            tree.slots.find((slot) => slot.sourceText === text)?.id;
        expect(idOf(after, 'n += 1')).toBe(idOf(before, 'n += 1'));
    });

    it('hold each of two broken tracks in a row at its last good text', () => {
        const registry = committed(
            [
                "kick: $saw('c1')",
                "hat: $noise('white')",
                "bass: $saw('c2')",
            ].join('\n'),
        );
        const plan = registry.planMerge(
            treeOf(
                ["kick: $saw('c1').", 'hat: $noise(', "bass: $saw('c3')"].join(
                    '\n',
                ),
            ),
        );
        expect(plan.diff.removedSlots).toEqual([]);
        expect(plan.diff.staleSlots).toEqual(['track:kick', 'track:hat']);
        expect(plan.diff.updatedSlots).toEqual(['track:bass']);
        expect(plan.nextCommitted.get('track:kick')?.sourceText).toBe(
            "kick: $saw('c1')",
        );
        expect(plan.nextCommitted.get('track:hat')?.sourceText).toBe(
            "hat: $noise('white')",
        );
    });
});
