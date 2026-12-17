import { describe, expect, it } from 'vitest';
import { buildPatchDocumentTree, parseShoreline } from '@shoreline/lang';
import {
    clearSlotRunState,
    getSlotRunState,
    recordSlotRun,
    renameSlotRunBuffer,
} from '../../../renderer/app/slotRunState';
import {
    buildDisplayPatchSnapshot,
    firstChangedSlotOffset,
} from '../displaySnapshot';

describe('buildDisplayPatchSnapshot', () => {
    it('projects slots, change badges, mixer, and control groups and locates the first changed slot', () => {
        const source = [
            'const root = "c2"',
            'bass: $saw(root)',
            'lead: $sine(',
            'hat: $noise()',
        ].join('\n');
        const tree = buildPatchDocumentTree(
            parseShoreline(source, {
                cache: false,
                dialect: 'sl2',
                recover: true,
            }),
        );

        const snap = buildDisplayPatchSnapshot(
            tree,
            {
                addedSlots: ['track:hat'],
                holeSlots: [],
                pinnedDeletedSlots: [],
                removedSlots: [],
                staleSlots: ['track:lead'],
                unchangedSlots: ['const:root'],
                updatedSlots: ['track:bass'],
            },
            [
                {
                    id: 'track:lead',
                    kind: 'track',
                    message: 'Syntax error in lead',
                    name: 'lead',
                    reason: 'syntax_error',
                    status: 'stale_running',
                },
            ],
            {
                controlGroups: [
                    {
                        controlModuleIds: ['__slider_bass/cut'],
                        path: ['bass'],
                        slotId: 'track:bass',
                    },
                ],
                mixer: {
                    outputModuleId: 'ROOT_OUTPUT',
                    strips: [],
                },
                slots: [
                    {
                        hardDeps: ['const:root'],
                        id: 'track:bass',
                        kind: 'track',
                        moduleIds: ['bass/$saw-1'],
                        name: 'bass',
                        symbolicDeps: [],
                    },
                ],
            },
        );

        const byId = new Map(snap.slots.map((s) => [s.id, s]));
        expect(byId.get('const:root')?.change).toBe('unchanged');
        expect(byId.get('track:bass')).toMatchObject({
            change: 'updated',
            moduleCount: 1,
            startLine: 2,
        });
        expect(byId.get('track:lead')).toMatchObject({
            change: 'stale',
            endLine: 3,
            errorMessage: 'Syntax error in lead',
            startLine: 3,
        });
        expect(byId.get('track:hat')).toMatchObject({
            change: 'added',
            endLine: 4,
            startLine: 4,
        });
        expect(snap.changedSlotIds).toEqual(['track:bass', 'track:hat']);
        expect(snap.staleSlotIds).toEqual(['track:lead']);
        expect(snap.controlGroups).toHaveLength(1);
        expect(snap.mixer?.outputModuleId).toBe('ROOT_OUTPUT');
        expect(firstChangedSlotOffset(snap)).toBe(source.indexOf('bass:'));
    });

    it('tracks, renames, and clears slotRunState without bumping runSeq on rename', () => {
        clearSlotRunState();
        const beforeSeq = getSlotRunState().runSeq;
        recordSlotRun({
            bufferId: 'untitled-1',
            diff: {
                addedSlots: ['track:bass'],
                holeSlots: [],
                pinnedDeletedSlots: [],
                removedSlots: [],
                staleSlots: [],
                unchangedSlots: [],
                updatedSlots: [],
            },
            source: 'bass: $saw(440)\n',
        });
        const recorded = getSlotRunState();
        expect(recorded.bufferId).toBe('untitled-1');
        expect(recorded.runSeq).toBe(beforeSeq + 1);
        expect(recorded.snapshot?.changedSlotIds).toEqual(['track:bass']);

        renameSlotRunBuffer('untitled-1', '/tmp/saved.sl2');
        const renamed = getSlotRunState();
        expect(renamed.bufferId).toBe('/tmp/saved.sl2');
        expect(renamed.runSeq).toBe(recorded.runSeq);

        clearSlotRunState();
        expect(getSlotRunState().snapshot).toBeNull();
        expect(getSlotRunState().bufferId).toBeNull();
    });
});
