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
    it('holds a committed slot missing where broken text now is', () => {
        const plan = registryOf(committed).planMerge(
            treeOf(['bass: $saw("c2")', 'lead: $sine(`e4', 'end: $saw("c3")']),
        );

        expect(plan.diff.removedSlots).toEqual([]);
        expect(plan.diff.staleSlots).toEqual(['track:lead', 'track:pad']);
        expect(plan.orderedCommitted.map((s) => s.id)).toEqual([
            'track:bass',
            'track:lead',
            'track:pad',
            'track:end',
        ]);
    });

    it('holds each of two broken tracks in a row as its own slot', () => {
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
        expect(plan.diff.staleSlots).toEqual(['track:lead', 'track:pad']);
        expect(plan.orderedCommitted.map((s) => s.id)).toEqual([
            'track:bass',
            'track:lead',
            'track:pad',
            'track:end',
        ]);
    });

    it('removes a missing slot whose neighbours parse', () => {
        const plan = registryOf(committed).planMerge(
            treeOf(['bass: $saw("c2")', 'lead: $sine(`e4', 'pad: $tri("g4")']),
        );

        expect(plan.diff.removedSlots).toEqual(['track:end']);
    });
});
