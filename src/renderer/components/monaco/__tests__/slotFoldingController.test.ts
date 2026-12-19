import { describe, expect, it } from 'vitest';
import { buildPatchDocumentTree, parseShoreline } from '@shoreline/lang';
import {
    computeSlotFoldingRanges,
    findTrackSlotAtOffset,
    listTrackSlots,
} from '../slotFoldingController';

const SAMPLE_PATCH = [
    'const root = "c2"',
    'bass: $saw(root)',
    '    .lpf(800)',
    '    .gain(3)',
    'lead: $sine("e4")',
    '    .gain(2)',
    'hat: $noise()',
].join('\n');

const parseTree = (src: string) =>
    buildPatchDocumentTree(
        parseShoreline(src, { cache: false, recover: true }),
    );

describe('slotFoldingController', () => {
    it('computes 1-based folding ranges for multiline top-level slots', () => {
        const tree = parseTree(SAMPLE_PATCH);

        expect(computeSlotFoldingRanges(tree)).toEqual([
            { end: 4, start: 2 },
            { end: 6, start: 5 },
        ]);
    });

    it('lists track slots in source order and resolves the track at an offset', () => {
        const tree = parseTree(SAMPLE_PATCH);

        expect(listTrackSlots(tree)).toEqual([
            { id: 'track:bass', kind: 'track', name: 'bass' },
            { id: 'track:lead', kind: 'track', name: 'lead' },
            { id: 'track:hat', kind: 'track', name: 'hat' },
        ]);

        // Inside `const root` -> null
        expect(findTrackSlotAtOffset(tree, 6)).toBeNull();
        // Inside `bass:` -> bass
        expect(
            findTrackSlotAtOffset(tree, SAMPLE_PATCH.indexOf('.lpf')),
        ).toEqual({
            id: 'track:bass',
            kind: 'track',
            name: 'bass',
        });
        // Inside `hat:` -> hat
        expect(
            findTrackSlotAtOffset(tree, SAMPLE_PATCH.indexOf('$noise')),
        ).toEqual({
            id: 'track:hat',
            kind: 'track',
            name: 'hat',
        });
    });
});
