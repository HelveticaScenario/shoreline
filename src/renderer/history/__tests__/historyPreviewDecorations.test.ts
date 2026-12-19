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
            differing: [],
            removedMarkers: [],
            segments: [],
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
        const { added, differing, segments, removedMarkers } =
            previewHighlights(LIVE, node);
        expect(added).toEqual([{ endLine: 5, startLine: 3 }]);
        expect(differing).toEqual([
            { kind: 'added', line: 3, name: 'pad', slotId: 'track:pad' },
        ]);
        expect(segments).toEqual([]);
        expect(removedMarkers).toEqual([]);
    });

    test('outlines a changed facet in the unclaimed tone', () => {
        const node = LIVE.replace('800', '1200');
        const { added, differing, segments } = previewHighlights(LIVE, node);
        expect(added).toEqual([]);
        expect(differing).toEqual([
            { kind: 'changed', line: 1, name: 'bass', slotId: 'track:bass' },
        ]);
        expect(segments.length).toBeGreaterThan(0);
        expect(segments.every((s) => s.group === 'unclaimed')).toBe(true);
        expect(segments.every((s) => s.line === 1)).toBe(true);
        const covered = segments.some(
            (s) =>
                s.startColumn <= node.indexOf('1200') + 1 &&
                s.endColumn >= node.indexOf('1200') + 5,
        );
        expect(covered).toBe(true);
    });

    test('names a slot only the buffer has after the nearest slot both keep', () => {
        const live = [
            "bass: $saw('c2')",
            "lead: $sine('c5')",
            "pad: $tri('c4')",
            '',
        ].join('\n');
        const node = ["bass: $saw('c2')", "pad: $tri('c4')", ''].join('\n');
        const { removedMarkers, added, segments } = previewHighlights(
            live,
            node,
        );
        expect(added).toEqual([]);
        expect(segments).toEqual([]);
        expect(removedMarkers).toEqual([
            expect.objectContaining({
                column: "bass: $saw('c2')".length + 1,
                group: 'unclaimed',
                label: 'lead',
                line: 1,
            }),
        ]);
    });

    test('names a removed first slot at the top', () => {
        const node = "lead: $sine('c5')\n";
        const { removedMarkers } = previewHighlights(LIVE, node);
        expect(removedMarkers).toEqual([
            expect.objectContaining({ column: 1, label: 'bass', line: 1 }),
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
        expect(classes).toContain('shoreline-slot-diff-updated');
        expect(classes).toContain(
            'shoreline-dirty-span shoreline-dirty-span--unclaimed',
        );
        expect(classes).toContain(
            'shoreline-dirty-removed shoreline-dirty-removed--unclaimed',
        );
    });
});
