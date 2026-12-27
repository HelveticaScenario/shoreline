// @vitest-environment jsdom

import { describe, expect, it, vi } from 'vitest';
import type { DirtyHighlight } from '../dirtyHighlights';
import { layoutEditor, monaco } from './layoutEditor';

vi.mock('../slotDiffHighlights.css', () => ({}));

import { createDirtyMarks } from '../dirtyMarks';

const { TrackedRangeStickiness } = monaco.editor;

function drawn(highlight: Partial<DirtyHighlight>) {
    const text = layoutEditor("a: $saw(1)\nb: $saw(2)\nc: $saw('c')");
    const statement = {
        endColumn: 11,
        endLineNumber: 1,
        startColumn: 1,
        startLineNumber: 1,
    };
    createDirtyMarks(text.editor, monaco).show([
        {
            afterLine: null,
            facetId: 'track:a::saw',
            ghost: '800',
            group: 'self',
            hover: 'Unapplied cutoff edit',
            isRemoved: false,
            range: { ...statement, endColumn: 9, startColumn: 5 },
            slotId: 'track:a',
            statement: { code: 'a: $saw(1)', range: statement },
            title: 'Unapplied cutoff edit',
            ...highlight,
        },
    ]);
    return { options: text.options()[0], shown: text.shown() };
}

describe('createDirtyMarks', () => {
    it('outlines an edit and its ghost together on one line', () => {
        const { after, className, stickiness } = drawn({}).options;
        expect(className).toBe(
            'shoreline-dirty-span shoreline-dirty-span--self shoreline-dirty-span--joined',
        );
        expect(after).toMatchObject({
            content: ' ← 800',
            inlineClassName:
                'shoreline-playing-ghost shoreline-playing-ghost--self shoreline-playing-ghost--replaced shoreline-dirty-span shoreline-dirty-span--self shoreline-playing-ghost--joined',
        });
        expect(stickiness).toBe(
            TrackedRangeStickiness.GrowsOnlyWhenTypingAfter,
        );
    });

    it('closes the outline of an edit over several lines before its ghost', () => {
        const range = {
            endColumn: 2,
            endLineNumber: 3,
            startColumn: 5,
            startLineNumber: 1,
        };
        const { after, className } = drawn({ range }).options;
        expect(className).not.toContain('--joined');
        expect(after?.inlineClassName).not.toContain('--joined');
    });

    it('only outlines code that nothing plays in place of', () => {
        const { after, className, stickiness } = drawn({
            ghost: null,
            group: 'other',
        }).options;
        expect(className).toBe(
            'shoreline-dirty-span shoreline-dirty-span--other',
        );
        expect(after).toBeNull();
        expect(stickiness).toBe(
            TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
        );
    });

    it('strikes through code that nothing replaces, with no outline or arrow', () => {
        const { options } = drawn({ ghost: '.lpf(800)', isRemoved: true });
        expect(options.className).toBeNull();
        expect(options.showIfCollapsed).toBe(true);
        expect(options.after).toMatchObject({
            content: '.lpf(800)',
            inlineClassName:
                'shoreline-playing-ghost shoreline-playing-ghost--self shoreline-playing-ghost--removed',
        });
    });

    it('gives a statement gone from the text a line of its own', () => {
        const { options, shown } = drawn({
            afterLine: 2,
            ghost: "lead: $sine('c4')",
            isRemoved: true,
        });
        expect(options.after).toBeNull();
        expect(shown).toBe(
            "a: $saw(1)\nb: $saw(2)\n~ lead: $sine('c4')\nc: $saw('c')",
        );
    });
});
