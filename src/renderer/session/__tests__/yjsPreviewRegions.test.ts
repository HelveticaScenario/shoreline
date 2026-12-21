import { describe, expect, it } from 'vitest';
import {
    composePreview,
    editsAroundPreviews,
    modelStarts,
    regionsAfterDocEdits,
    regionsAfterLanding,
    regionsAfterPreviewEdit,
    textDiff,
    type PreviewRegion,
} from '../yjsPreviewRegions';

const DOC = 'a = 1\nb = 2\nc = 3\n';
/** Peer `slider:a` previews `a = 7`; this peer previews `c = 9`. */
const REGIONS: PreviewRegion[] = [
    { docEnd: 5, docStart: 4, owners: ['slider:a'], text: '7' },
    { docEnd: 17, docStart: 16, owners: ['local'], text: '9' },
];
const MODEL = 'a = 7\nb = 2\nc = 9\n';

describe('preview regions', () => {
    it('compose into the model text', () => {
        expect(composePreview(DOC, REGIONS)).toBe(MODEL);
        expect(modelStarts(REGIONS)).toEqual([4, 16]);
    });

    it('move with doc edits beside them and give way to edits meeting them', () => {
        const inserted = regionsAfterDocEdits(REGIONS, [
            { endOffset: 6, startOffset: 6, text: 'x\n' },
        ]);
        expect(inserted.map((r) => r?.docStart)).toEqual([4, 18]);
        const committed = regionsAfterDocEdits(REGIONS, [
            { endOffset: 5, startOffset: 4, text: '8' },
        ]);
        expect(committed).toEqual([null, REGIONS[1]]);
    });

    it("track each owner's preview apart", () => {
        const first = REGIONS.slice(0, 1);
        const both = regionsAfterPreviewEdit(DOC, first, 'local', {
            end: 17,
            start: 16,
            text: '9',
        });
        expect(both).toEqual(REGIONS);
        const back = { end: 17, start: 16, text: '3' };
        expect(regionsAfterPreviewEdit(DOC, both, 'local', back)).toEqual(
            first,
        );
    });

    it('place a preview after one that changed the length before it', () => {
        const [a] = regionsAfterPreviewEdit(DOC, [], 'slider:a', {
            end: 5,
            start: 4,
            text: '1000',
        });
        const both = regionsAfterPreviewEdit(DOC, [a], 'local', {
            end: 20,
            start: 19,
            text: '9',
        });
        expect(both).toEqual([a, REGIONS[1]]);
    });

    it('join into one shared region when owners preview the same text', () => {
        const [joined, ...rest] = regionsAfterPreviewEdit(
            DOC,
            REGIONS,
            'local',
            { end: 11, start: 3, text: '=5' },
        );
        expect(joined).toEqual({
            docEnd: 11,
            docStart: 3,
            owners: ['slider:a', 'local'],
            text: '=5',
        });
        expect(rest).toEqual([REGIONS[1]]);
    });

    it("leave the others' previews once one lands in the doc", () => {
        const landed = {
            docEnd: 5,
            docStart: 4,
            owners: ['local'],
            text: '10',
        };
        const other = { ...REGIONS[1], owners: ['slider:c'] };
        expect(regionsAfterLanding([landed, other], [landed])).toEqual([
            { ...other, docEnd: 18, docStart: 17 },
        ]);
    });

    it('edit the model around the previews it keeps', () => {
        const edits = editsAroundPreviews(
            MODEL,
            [4, 16],
            'a = 7\nb = 22\nc = 9\n',
            [4, 17],
            ['7', '9'],
        );
        expect(edits).toEqual([{ end: 11, start: 11, text: '2' }]);
    });

    it('diff whole characters, never half an emoji', () => {
        expect(textDiff('x\u{1F600}y', 'x\u{1F601}y')).toEqual({
            end: 3,
            start: 1,
            text: '\u{1F601}',
        });
        expect(textDiff('same', 'same')).toBeNull();
    });
});
