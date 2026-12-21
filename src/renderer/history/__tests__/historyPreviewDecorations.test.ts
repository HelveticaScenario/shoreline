import { describe, expect, test } from 'vitest';
import type { Monaco } from '../../hooks/useCustomMonaco';
import {
    previewDecorations,
    previewHighlights,
} from '../historyPreviewDecorations';

const LIVE = ["bass: $saw('c2').lpf(800)", "lead: $sine('c5')", ''].join('\n');

describe('previewHighlights', () => {
    test('marks nothing when the node is the buffer', () => {
        expect(previewHighlights(LIVE, LIVE)).toEqual({
            added: [],
            changed: [],
        });
    });

    test('marks a slot only the node has, whole', () => {
        const node = [
            "bass: $saw('c2').lpf(800)",
            "lead: $sine('c5')",
            'pad: $sine(',
            "  'c4',",
            ')',
            '',
        ].join('\n');
        expect(previewHighlights(LIVE, node)).toEqual({
            added: [{ endLine: 5, startLine: 3 }],
            changed: [],
        });
    });

    test('marks just the facet that changed', () => {
        const node = LIVE.replace('800', '1200');
        const { added, changed } = previewHighlights(LIVE, node);
        expect(added).toEqual([]);
        expect(changed).toEqual([
            expect.objectContaining({
                range: {
                    endColumn: node.indexOf('1200') + 5,
                    endLineNumber: 1,
                    startColumn: node.indexOf('1200') + 1,
                    startLineNumber: 1,
                },
                removed: null,
            }),
        ]);
    });

    test('names a module only the buffer has where it would sit', () => {
        const node = LIVE.replace('.lpf(800)', '');
        const { changed } = previewHighlights(LIVE, node);
        expect(changed).toEqual([expect.objectContaining({ removed: 'lpf' })]);
    });

    test('names a slot only the buffer has after the nearest slot both keep', () => {
        const live = [
            "bass: $saw('c2')",
            "lead: $sine('c5')",
            "pad: $tri('c4')",
            '',
        ].join('\n');
        const node = ["bass: $saw('c2')", "pad: $tri('c4')", ''].join('\n');
        const at = "bass: $saw('c2')".length + 1;
        expect(previewHighlights(live, node)).toEqual({
            added: [],
            changed: [
                expect.objectContaining({
                    range: {
                        endColumn: at,
                        endLineNumber: 1,
                        startColumn: at,
                        startLineNumber: 1,
                    },
                    removed: 'lead',
                }),
            ],
        });
    });

    test('names a removed first slot at the top', () => {
        const { changed } = previewHighlights(LIVE, "lead: $sine('c5')\n");
        expect(changed).toEqual([
            expect.objectContaining({
                range: expect.objectContaining({
                    startColumn: 1,
                    startLineNumber: 1,
                }),
                removed: 'bass',
            }),
        ]);
    });
});

class Range {
    constructor(
        readonly startLineNumber: number,
        readonly startColumn: number,
        readonly endLineNumber: number,
        readonly endColumn: number,
    ) {}
}
const monaco = {
    editor: { OverviewRulerLane: { Left: 1 } },
    Range,
} as unknown as Monaco;

describe('previewDecorations', () => {
    test('draws added slots, changed code and removed slots in the slot diff look', () => {
        const live = "bass: $saw('c2').lpf(800)\nlead: $sine('c5')\n";
        const node = "bass: $saw('c2').lpf(1200)\npad: $sine('c4')\n";
        const classes = previewDecorations(
            monaco,
            previewHighlights(live, node),
        ).map((d) => d.options.className ?? d.options.after?.inlineClassName);
        expect(classes).toContain('history-preview-added');
        expect(classes).toContain(
            'shoreline-dirty-span shoreline-dirty-span--unclaimed',
        );
        expect(classes).toContain(
            'shoreline-dirty-removed shoreline-dirty-removed--unclaimed',
        );
    });
});
