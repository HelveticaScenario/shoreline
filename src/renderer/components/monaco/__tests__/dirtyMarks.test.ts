// @vitest-environment jsdom

import type { editor } from 'monaco-editor';
import { describe, expect, it, vi } from 'vitest';
import type { Monaco } from '../../../hooks/useCustomMonaco';
import type { DirtyHighlight } from '../dirtyHighlights';

vi.mock('../slotDiffHighlights.css', () => ({}));

import { createDirtyMarks } from '../dirtyMarks';

const monaco = {
    editor: {
        InjectedTextCursorStops: { Left: 'left' },
        OverviewRulerLane: { Left: 'left' },
        TrackedRangeStickiness: {
            GrowsOnlyWhenTypingAfter: 'grows after',
            NeverGrowsWhenTypingAtEdges: 'never grows',
        },
    },
} as unknown as Monaco;

function drawn(...highlights: Partial<DirtyHighlight>[]) {
    const set = vi.fn<(d: editor.IModelDeltaDecoration[]) => void>();
    const lines: editor.IViewZone[] = [];
    const ed = {
        applyFontInfo: () => {},
        changeViewZones: (
            change: (accessor: editor.IViewZoneChangeAccessor) => void,
        ) =>
            change({
                addZone: (zone) => String(lines.push(zone)),
                layoutZone: () => {},
                removeZone: () => {},
            }),
        createDecorationsCollection: () => ({ clear: () => {}, set }),
        getScrollTop: () => 0,
        getTopForLineNumber: () => 0,
        getVisibleRanges: () => [],
    } as unknown as editor.IStandaloneCodeEditor;
    createDirtyMarks(ed, monaco).show(
        highlights.map((highlight) => ({
            afterLine: null,
            ghost: '800',
            group: 'self',
            hover: 'Unapplied cutoff edit',
            isRemoved: false,
            range: {
                endColumn: 9,
                endLineNumber: 1,
                startColumn: 5,
                startLineNumber: 1,
            },
            title: 'Unapplied cutoff edit',
            ...highlight,
        })),
    );
    return {
        decorations: set.mock.lastCall![0].map(({ options }) => options),
        lines,
    };
}

describe('createDirtyMarks', () => {
    it('outlines an edit and its ghost together on one line', () => {
        const [{ after, className, stickiness }] = drawn({}).decorations;
        expect(className).toBe(
            'shoreline-dirty-span shoreline-dirty-span--self shoreline-dirty-span--joined',
        );
        expect(after).toMatchObject({
            content: ' ← 800',
            inlineClassName:
                'shoreline-playing-ghost shoreline-playing-ghost--self shoreline-playing-ghost--replaced shoreline-dirty-span shoreline-dirty-span--self shoreline-playing-ghost--joined',
        });
        expect(stickiness).toBe('grows after');
    });

    it('closes the outline of an edit over several lines before its ghost', () => {
        const range = {
            endColumn: 2,
            endLineNumber: 3,
            startColumn: 5,
            startLineNumber: 1,
        };
        const [{ after, className }] = drawn({ range }).decorations;
        expect(className).not.toContain('--joined');
        expect(after?.inlineClassName).not.toContain('--joined');
    });

    it('only outlines code that nothing plays in place of', () => {
        const [{ after, className, stickiness }] = drawn({
            ghost: null,
            group: 'other',
        }).decorations;
        expect(className).toBe(
            'shoreline-dirty-span shoreline-dirty-span--other',
        );
        expect(after).toBeUndefined();
        expect(stickiness).toBe('never grows');
    });

    it('strikes through code that nothing replaces, with no outline or arrow', () => {
        const [options] = drawn({
            ghost: '.lpf(800)',
            isRemoved: true,
        }).decorations;
        expect(options.className).toBeUndefined();
        expect(options.showIfCollapsed).toBe(true);
        expect(options.after).toMatchObject({
            content: '.lpf(800)',
            inlineClassName:
                'shoreline-playing-ghost shoreline-playing-ghost--self shoreline-playing-ghost--removed',
        });
    });

    it('gives a statement gone from the text a line of its own', () => {
        const { decorations, lines } = drawn({
            afterLine: 2,
            ghost: "lead: $sine('c4')",
            isRemoved: true,
        });
        expect(decorations[0].after).toBeUndefined();
        expect(lines).toHaveLength(1);
        expect(lines[0]).toMatchObject({
            afterLineNumber: 2,
            heightInLines: 1,
        });
        expect(lines[0].domNode.textContent).toBe("lead: $sine('c4')");
    });
});
