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
    it('keep the ID of a half-typed global setting', () => {
        const registry = committed(
            ['$setTempo(120)', "bass: $saw('c2')"].join('\n'),
        );
        const plan = registry.planMerge(
            treeOf(['$setTempo(12', "bass: $saw('c2')"].join('\n')),
        );
        expect(plan.diff.removedSlots).toEqual([]);
        expect(plan.diff.addedSlots).toEqual([]);
        expect(plan.diff.updatedSlots).toEqual(['setting:$setTempo']);
    });

    it('keep the ID of a half-typed statement and of the statements after it', () => {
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
        expect(plan.diff.addedSlots).toEqual([]);
        expect(plan.diff.updatedSlots).toEqual(['stmt:cfg']);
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

    it('keep the ID of each of two broken tracks in a row', () => {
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
        expect(plan.diff.addedSlots).toEqual([]);
        expect(plan.diff.updatedSlots).toEqual([
            'track:kick',
            'track:hat',
            'track:bass',
        ]);
    });
});
