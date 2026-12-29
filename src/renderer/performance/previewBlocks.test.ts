// @vitest-environment jsdom
import type { editor } from 'monaco-editor';
import { describe, expect, it, vi } from 'vitest';
import type { ModelRanges } from '../app/modelAnchors';
import { previewFrames } from '../video/previewFrames';
import { PreviewBlocks } from './previewBlocks';

const model = {} as editor.ITextModel;

const rangesAt = (endLineNumber: number) =>
    ({
        getRange: () => ({ endLineNumber, isEmpty: () => false }),
        model,
    }) as unknown as ModelRanges;

const zone = (index: number, decorationIndex: number | null) => ({
    decorationIndex,
    file: 'a',
    index,
    view: 'image' as const,
});

const frame = (index: number) => ({
    data: new Uint8Array(4),
    height: 1,
    index,
    width: 1,
});

describe('PreviewBlocks', () => {
    it('shows each anchored preview under its call, in its own buffer', () => {
        const blocks = new PreviewBlocks();
        blocks.setPreviews({
            decorations: rangesAt(3),
            zones: [zone(0, 0), zone(1, null)],
        });
        expect(blocks.blocksIn(model).map(({ line }) => line)).toEqual([2]);
        expect(blocks.blocksIn({} as editor.ITextModel)).toEqual([]);
    });

    it('tells of new frames of the previews it shows, until unsubscribed', () => {
        const blocks = new PreviewBlocks();
        blocks.setPreviews({ decorations: rangesAt(1), zones: [zone(2, 0)] });
        const changed = vi.fn();
        const stop = blocks.onBlocksChange(changed);
        previewFrames.publish(frame(0));
        expect(changed).not.toHaveBeenCalled();
        previewFrames.publish(frame(2));
        expect(changed).toHaveBeenCalledTimes(1);
        stop();
        previewFrames.publish(frame(2));
        expect(changed).toHaveBeenCalledTimes(1);
    });
});
