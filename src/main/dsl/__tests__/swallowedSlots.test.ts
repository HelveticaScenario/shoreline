import { buildPatchDocumentTree, parseShoreline } from '@shoreline/lang';
import { describe, expect, it } from 'vitest';
import { SlotRegistry } from '../slotRegistry';

const treeOf = (lines: string[]) =>
    buildPatchDocumentTree(parseShoreline(lines.join('\n'), { recover: true }));

function registryOf(lines: string[]): SlotRegistry {
    const registry = new SlotRegistry();
    registry.commit(registry.planMerge(treeOf(lines)).nextCommitted);
    return registry;
}

const committed = [
    'bass: $saw("c2")',
    'lead: $sine("e4")',
    'pad: $tri("g4")',
    'end: $saw("c3")',
];

describe('SlotRegistry and broken text', () => {
    it('keeps a committed slot the text lacks in a scoped merge, in its committed place', () => {
        const plan = registryOf(committed).planMerge(
            treeOf(['bass: $saw("c2")', 'lead: $sine(`e4', 'end: $saw("c3")']),
            new Set(['track:bass']),
        );

        expect(plan.isComplete).toBe(false);
        expect(plan.diff.removedSlots).toEqual([]);
        expect(plan.orderedCommitted.map((s) => s.id)).toEqual([
            'track:bass',
            'track:lead',
            'track:pad',
            'track:end',
        ]);
    });

    it('keeps each of two broken tracks in a row as its own slot', () => {
        const tree = treeOf([
            'bass: $saw("c2")',
            'lead: $sine(',
            'pad: $tri(`g4',
            'end: $saw("c3")',
        ]);
        const plan = registryOf(committed).planMerge(tree);

        expect(tree.slots.map((s) => [s.id, s.validity])).toEqual([
            ['track:bass', 'valid'],
            ['track:lead', 'syntax_error'],
            ['track:pad', 'syntax_error'],
            ['track:end', 'valid'],
        ]);
        expect(plan.diff.removedSlots).toEqual([]);
        expect(plan.diff.updatedSlots).toEqual(['track:lead', 'track:pad']);
    });

    it('removes a committed slot the text lacks in an unscoped merge, broken neighbours or not', () => {
        const registry = registryOf(committed);

        expect(
            registry.planMerge(
                treeOf([
                    'bass: $saw("c2")',
                    'lead: $sine(`e4',
                    'end: $saw("c3")',
                ]),
            ).diff.removedSlots,
        ).toEqual(['track:pad']);
        expect(
            registry.planMerge(
                treeOf([
                    'bass: $saw("c2")',
                    'lead: $sine(`e4',
                    'pad: $tri("g4")',
                ]),
            ).diff.removedSlots,
        ).toEqual(['track:end']);
    });
});
