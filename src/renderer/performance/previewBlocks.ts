import type { editor } from 'monaco-editor';
import { endLineOf } from '../app/modelAnchors';
import type { VideoPreviewAnchors } from '../app/videoPreviewAnchors';
import { tokens } from '../design';
import type {
    VideoPreviewFrame,
    VideoPreviewView,
} from '../../shared/video/videoGraph';
import { previewFrames } from '../video/previewFrames';
import {
    PREVIEW_PADDING,
    PREVIEW_ZONE_HEIGHT,
    drawPreview,
} from '../video/previewViews';
import type { InlineBlock, InlineBlockSource } from './inlineBlocks';

/** The side of a checkerboard square, as the editor's panels draw it. */
const CHECK_SIZE = 6;

function paintCheckerboard(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
): void {
    const { muted, secondary } = tokens.color.text;
    ctx.fillStyle = secondary;
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = muted;
    for (let row = 0; row * CHECK_SIZE < height; row++) {
        for (let column = row % 2; column * CHECK_SIZE < width; column += 2) {
            const x = column * CHECK_SIZE;
            const y = row * CHECK_SIZE;
            ctx.fillRect(
                x,
                y,
                Math.min(CHECK_SIZE, width - x),
                Math.min(CHECK_SIZE, height - y),
            );
        }
    }
}

/** One preview's latest frame, drawn in its view only when it is shown. */
class PreviewPanel {
    private readonly canvas = document.createElement('canvas');
    private drawn: VideoPreviewFrame | null = null;
    frame: VideoPreviewFrame | null = null;

    constructor(private readonly view: VideoPreviewView) {}

    paint(ctx: CanvasRenderingContext2D, zoneHeight: number): void {
        const { canvas, frame, view } = this;
        if (frame === null) return;
        if (this.drawn !== frame) {
            drawPreview(canvas, view, frame);
            this.drawn = frame;
        }
        const height = zoneHeight - PREVIEW_PADDING;
        // Inside a border one unit wide.
        const innerHeight = height - 2;
        const innerWidth = (innerHeight * canvas.width) / canvas.height;
        ctx.translate(0, PREVIEW_PADDING / 2);
        ctx.fillStyle = tokens.color.bg.canvas;
        ctx.fillRect(0, 0, innerWidth + 2, height);
        ctx.strokeStyle = tokens.color.viz.previewBorder;
        ctx.lineWidth = 1;
        ctx.strokeRect(0.5, 0.5, innerWidth + 1, height - 1);
        ctx.translate(1, 1);
        if (view === 'image') paintCheckerboard(ctx, innerWidth, innerHeight);
        ctx.drawImage(canvas, 0, 0, innerWidth, innerHeight);
    }
}

/** The running patch's `$v.preview` panels, for the performance view. */
export class PreviewBlocks implements InlineBlockSource {
    private anchors: VideoPreviewAnchors = { decorations: null, zones: [] };
    /** By the index that frames carry. */
    private panels = new Map<number, PreviewPanel>();

    /** Takes the running patch's previews, and the ranges of their calls. */
    setPreviews(anchors: VideoPreviewAnchors): void {
        // The ranges are one patch's, so while they stay, a picture that holds
        // still keeps its last frame.
        if (anchors.decorations !== this.anchors.decorations) {
            this.panels = new Map(
                anchors.zones.map(({ index, view }) => [
                    index,
                    new PreviewPanel(view),
                ]),
            );
        }
        this.anchors = anchors;
    }

    blocksIn(model: editor.ITextModel): InlineBlock[] {
        const { decorations, zones } = this.anchors;
        if (decorations?.model !== model) return [];
        return zones.flatMap(({ decorationIndex, index, view }) => {
            const line = endLineOf(decorations, decorationIndex);
            const panel = this.panels.get(index);
            if (line === null || panel === undefined) return [];
            const height = PREVIEW_ZONE_HEIGHT[view];
            return [
                {
                    hasOwnGround: true,
                    height: () => height,
                    line: line - 1,
                    paint: (ctx: CanvasRenderingContext2D) =>
                        panel.paint(ctx, height),
                },
            ];
        });
    }

    onBlocksChange(listener: () => void): () => void {
        return previewFrames.subscribe((frame) => {
            const panel = this.panels.get(frame.index);
            if (panel === undefined) return;
            panel.frame = frame;
            listener();
        });
    }

    setWatched(): void {
        // The video renderer draws previews whichever buffer the editor shows.
    }
}
