import { describe, expect, it } from 'vitest';
import { buildPatchDocumentTree, parseShoreline } from '@shoreline/lang';
import { computeSlotFoldingRanges } from '../slotFoldingController';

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
});
