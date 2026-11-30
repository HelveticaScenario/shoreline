import ts from 'typescript';
import { describe, expect, test } from 'vitest';

import {
    editorInternalNames,
    groupSuffixAt,
    onLabelOutsideName,
    renamePosition,
    trackLabelView,
} from '../trackLabelBindings';

describe('trackLabelView', () => {
    test('a patch with a parse error at its end still binds its tracks', () => {
        const view = trackLabelView(ts, `bass: $saw('c2')\nbass.`);
        expect(view.tracks.map((t) => t.track.name)).toEqual(['bass']);
    });

    test('labels are read where the patch writes them, past its bindings', () => {
        const source = "$sine(a := 1)\nS_bass$2: $saw('c2')";
        const [track] = trackLabelView(ts, source).tracks;
        expect(source.slice(track.labelStart, track.labelEnd)).toBe('S_bass$2');
        expect(source.slice(track.nameStart, track.nameEnd)).toBe('bass');
    });

    test('a label is its name and nothing else', () => {
        const source = `S_bass$2: $saw('c2')`;
        const view = trackLabelView(ts, source);
        expect(onLabelOutsideName(view, 0)).toBe(true);
        expect(onLabelOutsideName(view, 3)).toBe(false);
        expect(onLabelOutsideName(view, 7)).toBe(true);
    });

    test('a rename on a label prefix is its name, and none is its channel', () => {
        const source = `S__bass$2: $saw('c2')\nbass.scope()`;
        const view = trackLabelView(ts, source);
        expect(renamePosition(view, 0)).toBe(3);
        expect(renamePosition(view, 2)).toBe(3);
        expect(renamePosition(view, 5)).toBe(5);
        expect(onLabelOutsideName(view, renamePosition(view, 0))).toBe(false);
        expect(onLabelOutsideName(view, renamePosition(view, 8))).toBe(true);
        const use = source.indexOf('bass.scope');
        expect(renamePosition(view, use)).toBe(use);
    });

    test('a group suffix names its group', () => {
        const source = `drums: $group()\n_kick$drums: $sine('c1')\nlead$synths: $saw('c3')`;
        const view = trackLabelView(ts, source);
        const suffix = source.indexOf('$drums') + 1;
        expect(groupSuffixAt(view, suffix + 2)).toEqual({
            length: 5,
            start: suffix,
        });
        expect(onLabelOutsideName(view, suffix + 2)).toBe(false);
        // No track is named synths, so its suffix reads no name.
        expect(onLabelOutsideName(view, source.indexOf('synths'))).toBe(true);
    });
});

test("completion leaves out the editor's own names and keeps a patch's", () => {
    const isInternal = editorInternalNames('declare const __libOnly: number;');
    expect(isInternal('__libOnly')).toBe(true);
    expect(isInternal('__track')).toBe(true);
    expect(isInternal('__tracks')).toBe(true);
    expect(isInternal('__TrackBinding')).toBe(true);
    expect(isInternal('__mine')).toBe(false);
    expect(isInternal('$sine')).toBe(false);
});
