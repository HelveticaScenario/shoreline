import type { editor } from 'monaco-editor';

/**
 * A read-only drawing of a scope, a piano roll, a panel or a preview, which the
 * performance view shows under a line of the code. Its sizes are in the
 * editor's CSS pixels; the view scales them with the size of its code.
 */
export interface InlineBlock {
    /** The 0-based line the block goes under. */
    line: number;
    /** Whether the block paints a ground of its own, so it goes without the
     *  view's backing. */
    hasOwnGround?: boolean;
    /** The block's height when it is `width` wide. */
    height(width: number): number;
    /**
     * Paints the block over its backing, from (0, 0) to (`width`, `height`).
     * What falls outside is clipped, and the context is restored afterwards.
     */
    paint(ctx: CanvasRenderingContext2D, width: number, height: number): void;
}

/** What a block draws, apart from its place in the code. */
export type BlockPicture = Omit<InlineBlock, 'line'>;

/** Something whose views the performance view shows as blocks. */
export interface InlineBlockSource {
    /** The blocks anchored in `model`, in the order they stack under a line. */
    blocksIn(model: editor.ITextModel): InlineBlock[];
    /** Calls `listener` when a block appears, goes or looks different. */
    onBlocksChange(listener: () => void): () => void;
    /**
     * Whether the performance view shows the blocks. While it does, the
     * source keeps them up to date even when the editor shows another buffer.
     */
    setWatched(watched: boolean): void;
}

/** The listeners of one {@link InlineBlockSource}. */
export class BlockListeners {
    private readonly listeners = new Set<() => void>();

    readonly add = (listener: () => void): (() => void) => {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    };

    notify(): void {
        for (const listener of this.listeners) listener();
    }
}
