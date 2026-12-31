import { tokens } from '../design';
import type { CodeFrame, CodeLayout, CodeLook } from './drawCode';
import type { InlineBlock } from './inlineBlocks';
import { paintWithin } from './paintText';

/** Units left clear above and below a block. */
const BLOCK_MARGIN = 3;

/** A block at the size the view shows it. */
export interface PlacedBlock extends InlineBlock {
    /** Its height in rows of code, the space around it included. It covers
     *  whole canvas pixels. */
    rows: number;
}

export function placeBlock(
    block: InlineBlock,
    look: CodeLook,
    { blockScale, blockWidth }: CodeLayout,
): PlacedBlock {
    const height = block.height(blockWidth) + 2 * BLOCK_MARGIN;
    return {
        ...block,
        rows: Math.ceil(height * blockScale) / look.lineHeightPx,
    };
}

/** Draws the blocks in view, which stay put when the text scrolls sideways. */
export function drawBlocks(
    ctx: CanvasRenderingContext2D,
    frame: CodeFrame,
    look: CodeLook,
    layout: CodeLayout,
    yOf: (row: number) => number,
): void {
    const { blockScale, blockWidth } = layout;
    frame.blocks.forEach((block, i) => {
        const y = yOf(frame.rows.blockTops[i]);
        const heightPx = block.rows * look.lineHeightPx;
        if (y >= layout.height || y + heightPx <= 0) return;
        ctx.save();
        ctx.translate(layout.textX, y);
        ctx.scale(blockScale, blockScale);
        const height = heightPx / blockScale - 2 * BLOCK_MARGIN;
        paintWithin(ctx, 0, BLOCK_MARGIN, blockWidth, height, () => {
            if (!block.hasOwnGround) {
                ctx.globalAlpha = look.backing;
                ctx.fillStyle = tokens.color.bg.primary;
                ctx.fillRect(0, 0, blockWidth, height);
                ctx.globalAlpha = 1;
            }
            block.paint(ctx, blockWidth, height);
        });
        ctx.restore();
    });
}
