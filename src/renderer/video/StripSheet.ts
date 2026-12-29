/// <reference types="@webgpu/types" />
import { type PictureCell, stripPictures } from './stripPictures';

/** Pixels of a strip's picture: twice its size on screen, for dense displays. */
export const CELL = { height: 126, width: 224 } as const;

/** Where the pictures of the strips on view go. */
export interface StripTarget {
    /** The cell of each track, by its key. */
    cells: ReadonlyMap<string, PictureCell>;
    view: GPUTextureView;
}

/** A cell for each of `keys`, in rows of at most `widest` pixels, and the size of them all. */
export function layOut(
    keys: Iterable<string>,
    widest: number,
): { cells: Map<string, PictureCell>; height: number; width: number } {
    const columns = Math.floor(widest / CELL.width);
    const cells = new Map(
        [...keys].map((key, k) => [
            key,
            {
                ...CELL,
                x: (k % columns) * CELL.width,
                y: Math.floor(k / columns) * CELL.height,
            },
        ]),
    );
    return {
        cells,
        height: Math.ceil(cells.size / columns) * CELL.height,
        width: Math.min(cells.size, columns) * CELL.width,
    };
}

/** The canvas that holds the pictures of the strips on view, while there are any. */
export class StripSheet {
    private context: GPUCanvasContext | null = null;

    /** `format` is that of the pictures drawn. */
    constructor(
        private readonly device: GPUDevice,
        private readonly format: GPUTextureFormat,
    ) {}

    /** A cell for each strip on view, to draw before this task ends; null without any. */
    open(): (StripTarget & { image: CanvasImageSource }) | null {
        const { cells, height, width } = layOut(
            stripPictures.keys,
            this.device.limits.maxTextureDimension2D,
        );
        if (cells.size === 0) {
            this.context?.unconfigure();
            this.context = null;
            return null;
        }
        this.context ??= this.create();
        const canvas = this.context.canvas;
        if (canvas.width !== width) canvas.width = width;
        if (canvas.height !== height) canvas.height = height;
        const view = this.context.getCurrentTexture().createView();
        return { cells, image: canvas, view };
    }

    private create(): GPUCanvasContext {
        const context = document.createElement('canvas').getContext('webgpu')!;
        const { device, format } = this;
        context.configure({ alphaMode: 'opaque', device, format });
        return context;
    }
}
