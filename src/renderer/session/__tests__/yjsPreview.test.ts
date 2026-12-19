import * as Y from 'yjs';
import { describe, expect, it, vi } from 'vitest';
import {
    createDocEntry,
    replaceDocParts,
    type RendererDocEntry,
} from '../yjsDocEntry';
import { mergeHydrateState } from '../yjsHydrateMerge';
import { applyLocalChangesAroundPreview } from '../yjsPreview';
import { computePreviewSpan } from '../yjsPreviewRegions';

/** A hydrated entry whose doc holds `docText` and whose model shows `modelText`. */
function previewing(docText: string, modelText: string) {
    const entry = createDocEntry('main.sl', docText);
    entry.text.insert(0, docText);
    entry.hydrated = true;
    const span = computePreviewSpan(docText, modelText)!;
    entry.previewSpan = span;
    return { entry, span };
}

describe('applyLocalChangesAroundPreview', () => {
    // The model shows `3` where the doc says `1`, at offset 8.
    const DOC = 'aaa cut 1 bbb';
    const MODEL = 'aaa cut 3 bbb';
    const cases = [
        { at: 0, length: 0, outside: true, what: 'before the preview' },
        { at: 10, length: 0, outside: true, what: 'after the preview' },
        { at: 8, length: 0, outside: true, what: 'touching its start' },
        { at: 9, length: 0, outside: true, what: 'touching its end' },
        { at: 7, length: 3, outside: false, what: 'across its start' },
        { at: 8, length: 1, outside: false, what: 'inside it' },
    ];
    for (const { at, length, outside, what } of cases) {
        it(`maps a change ${what}`, () => {
            const { entry, span } = previewing(DOC, MODEL);
            const typed = `${MODEL.slice(0, at)}X${MODEL.slice(at + length)}`;
            applyLocalChangesAroundPreview(
                entry,
                span,
                [{ rangeLength: length, rangeOffset: at, text: 'X' }],
                () => typed,
            );
            if (outside) {
                expect(entry.text.toJSON()).toBe(
                    `${DOC.slice(0, at)}X${DOC.slice(at + length)}`,
                );
                const next = entry.previewSpan!;
                expect(typed.slice(next.start, next.modelEnd)).toBe('3');
                expect(entry.text.toJSON().slice(next.start, next.docEnd)).toBe(
                    '1',
                );
            } else {
                expect(entry.text.toJSON()).toBe(typed);
                expect(entry.previewSpan).toBeNull();
            }
        });
    }
});

describe('mergeHydrateState', () => {
    const stateOf = (doc: Y.Doc) => Y.encodeStateAsUpdate(doc);

    it('takes the session state into a doc with no history of its own', () => {
        const remote = new Y.Doc();
        remote.getText('content').insert(0, 'shared');
        const entry = createDocEntry('main.sl', null);
        const replace = vi.fn();
        expect(mergeHydrateState(entry, stateOf(remote), replace)).toBeNull();
        expect(entry.text.toJSON()).toBe('shared');
        expect(replace).not.toHaveBeenCalled();
    });

    it('merges a doc sharing history and returns its local edits', () => {
        const entry = createDocEntry('main.sl', null);
        entry.text.insert(0, 'base');
        const remote = new Y.Doc();
        Y.applyUpdate(remote, stateOf(entry.doc));
        remote.getText('content').insert(4, ' remote');
        entry.text.insert(0, 'local ');
        const push = mergeHydrateState(entry, stateOf(remote), vi.fn());
        expect(entry.text.toJSON()).toBe('local base remote');
        expect(push).not.toBeNull();
        Y.applyUpdate(remote, push!);
        expect(remote.getText('content').toJSON()).toBe('local base remote');
    });

    it('replaces a doc from a distinct history instead of duplicating text', () => {
        const entry: RendererDocEntry = createDocEntry('main.sl', null);
        entry.text.insert(0, 'same');
        const remote = new Y.Doc();
        remote.getText('content').insert(0, 'same');
        const replace = vi.fn(() => replaceDocParts(entry));
        expect(mergeHydrateState(entry, stateOf(remote), replace)).toBeNull();
        expect(replace).toHaveBeenCalledOnce();
        expect(entry.text.toJSON()).toBe('same');
    });
});
