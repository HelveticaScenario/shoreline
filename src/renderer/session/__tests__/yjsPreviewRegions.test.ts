import { describe, expect, it } from 'vitest';
import {
    composePreview,
    editsAroundPreviews,
    modelStarts,
    regionsAfterDocEdits,
    regionsAfterLanding,
    regionsWithOwnerPreview,
    type PreviewRegion,
} from '../yjsPreviewRegions';

const DOC = 'a = 1\nb = 2\nc = 3\n';
/** Peer `slider:a` previews `a = 7`; this peer previews `c = 9`. */
const REGIONS: PreviewRegion[] = [
    { docEnd: 5, docStart: 4, owner: 'slider:a', text: '7' },
    { docEnd: 17, docStart: 16, owner: 'local', text: '9' },
];
const MODEL = 'a = 7\nb = 2\nc = 9\n';

describe('preview regions', () => {
    it('compose into the model text', () => {
        expect(composePreview(DOC, REGIONS)).toBe(MODEL);
        expect(modelStarts(REGIONS)).toEqual([4, 16]);
    });

    it('move with doc edits beside them and give way to edits touching them', () => {
        const inserted = regionsAfterDocEdits(REGIONS, [
            { endOffset: 6, startOffset: 6, text: 'x\n' },
        ]);
        expect(inserted.map((r) => r.docStart)).toEqual([4, 18]);
        const committed = regionsAfterDocEdits(REGIONS, [
            { endOffset: 5, startOffset: 4, text: '8' },
        ]);
        expect(committed.map((r) => r.owner)).toEqual(['local']);
    });

    it("track each owner's preview apart", () => {
        const regions = regionsWithOwnerPreview(
            DOC,
            REGIONS.slice(0, 1),
            'local',
            MODEL,
        );
        expect(regions).toEqual(REGIONS);
        expect(
            regionsWithOwnerPreview(
                DOC,
                REGIONS,
                'local',
                'a = 7\nb = 2\nc = 3\n',
            ),
        ).toEqual(REGIONS.slice(0, 1));
    });

    it("lose track when an owner's preview reaches into another's", () => {
        expect(
            regionsWithOwnerPreview(
                DOC,
                REGIONS.slice(0, 1),
                'local',
                'a = 75\nb = 2\nc = 3\n',
            ),
        ).toBeNull();
    });

    it("leave the others' previews once one lands in the doc", () => {
        const rest = regionsAfterLanding(
            [
                { docEnd: 5, docStart: 4, owner: 'local', text: '10' },
                { docEnd: 17, docStart: 16, owner: 'slider:c', text: '9' },
            ],
            'local',
        );
        expect(rest).toEqual([
            { docEnd: 18, docStart: 17, owner: 'slider:c', text: '9' },
        ]);
    });

    it('edit the model around the previews it keeps', () => {
        const next = 'a = 7\nb = 22\nc = 9\n';
        const edits = editsAroundPreviews(
            MODEL,
            [4, 16],
            next,
            [4, 17],
            ['7', '9'],
        );
        expect(edits).toEqual([{ end: 11, start: 11, text: '2' }]);
        expect(
            editsAroundPreviews('a = 5\nb = 2\nc = 9\n', [4], next, [4], ['7']),
        ).toBeNull();
    });
});
