import type { PatchGraph, ValidationError } from '@modular/core';
import { buildPatchDocumentTree, parseShoreline } from '@shoreline/lang';
import { describe, expect, it } from 'vitest';
import { SlotRegistry } from '../slotRegistry';
import { attributeValidationErrors } from '../slots/slotOwnership';

const treeOf = (lines: string[]) =>
    buildPatchDocumentTree(parseShoreline(lines.join('\n'), { recover: true }));

/** The merge of `next` over a registry that committed `prev`. */
function planOver(prev: string[], next: string[], targets?: string[]) {
    const registry = new SlotRegistry();
    registry.commit(registry.planMerge(treeOf(prev)).nextCommitted);
    const tree = treeOf(next);
    const plan = registry.planMerge(
        tree,
        undefined,
        targets ? new Set(targets) : undefined,
    );
    return { plan, tree };
}

const patchOwning = (owners: Record<string, string[]>): PatchGraph =>
    ({
        modules: [],
        scopes: [],
        slots: Object.entries(owners).map(([id, moduleIds]) => ({
            hardDeps: [],
            id,
            kind: 'track',
            moduleIds,
            symbolicDeps: [],
        })),
    }) as unknown as PatchGraph;

const error = (moduleId: string): ValidationError => ({
    field: 'freq',
    message: 'out of range',
    moduleId,
});

describe('attributeValidationErrors', () => {
    it('gives a clock error to the clock setting this run changed', () => {
        const { plan, tree } = planOver(
            ['$setGroove(0.2)', '$setTempo(120)', 'bass: $saw("c2")'],
            ['$setGroove(0.2)', '$setTempo(9000)', 'bass: $saw("c2")'],
        );

        const { changed } = attributeValidationErrors(
            [error('ROOT_CLOCK')],
            plan,
            tree,
            patchOwning({}),
        );

        expect([...changed.keys()]).toEqual(['setting:$setTempo']);
    });

    it('gives an unchanged sender’s error to the bus edit that broke it', () => {
        const { plan, tree } = planOver(
            [
                'verb: $bus((sig) => sig)',
                'drums: $saw("c2").track({ sends: [verb, 2] })',
            ],
            [
                'verb: $bus((sig) => sig.lpf("c5"))',
                'drums: $saw("c2").track({ sends: [verb, 2] })',
            ],
        );

        const { changed, held } = attributeValidationErrors(
            [error('drums/$saw-1')],
            plan,
            tree,
            patchOwning({ 'track:drums': ['drums/$saw-1'] }),
        );

        expect([...changed.keys()]).toEqual(['track:verb']);
        expect([...held]).toEqual([]);
    });

    it('holds an unclaimed slot whose snapshot fails in a scoped run', () => {
        const { plan, tree } = planOver(
            ['bass: $saw("c2")', 'lead: $sine("e4")'],
            ['bass: $saw("c2")', 'lead: $sine("g4")'],
            ['track:lead'],
        );

        const { changed, held } = attributeValidationErrors(
            [error('bass/$saw-1')],
            plan,
            tree,
            patchOwning({ 'track:bass': ['bass/$saw-1'] }),
        );

        expect([...changed.keys()]).toEqual([]);
        expect([...held]).toEqual(['track:bass']);
    });
});
