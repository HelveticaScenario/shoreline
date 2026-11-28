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
    test('appends one declaration per track and keeps the patch as written', () => {
        const source = `bass: $saw('c2')\nlead$2: $sine('c4')`;
        const view = trackLabelView(ts, source);
        expect(view.text.startsWith(source)).toBe(true);
        const appended = view.text.slice(source.length);
        expect(appended).toContain("bass: ($saw('c2'))");
        expect(appended).toContain(
            'var bass = __trackBinding(__tracks().bass)',
        );
        expect(appended).toContain(
            'var lead = __trackBinding(__tracks().lead)',
        );
    });

    test('a patch with a parse error at its end still binds its tracks', () => {
        const source = `bass: $saw('c2')\nbass.`;
        const view = trackLabelView(ts, source);
        expect(view.bindings).toHaveLength(1);
    });

    test('a patch that leaves a block open binds nothing', () => {
        const view = trackLabelView(ts, `bass: $saw('c2')\nif (1) {`);
        expect(view.bindings).toEqual([]);
        expect(view.text).toBe(`bass: $saw('c2')\nif (1) {`);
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
    const isInternal = editorInternalNames(
        'declare function __trackBinding<T>(value: T): T;',
    );
    expect(isInternal('__tracks')).toBe(true);
    expect(isInternal('__trackBinding')).toBe(true);
    expect(isInternal('__mine')).toBe(false);
    expect(isInternal('$sine')).toBe(false);
});
