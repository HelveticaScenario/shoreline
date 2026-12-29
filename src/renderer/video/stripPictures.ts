/** Where a strip's picture lies in the image that holds those of all strips. */
export interface PictureCell {
    x: number;
    y: number;
    width: number;
    height: number;
}

/** Copies the picture out of `image`, which holds it only during the call. */
export type PictureListener = (
    image: CanvasImageSource,
    cell: PictureCell,
) => void;

const listeners = new Map<string, PictureListener>();
let isAwaited = false;

/** The strips on view, whose tracks' pictures the video renderer hands out. */
export const stripPictures = {
    /** The tracks someone shows. Empty: nothing is drawn for them. */
    get keys(): Iterable<string> {
        return listeners.keys();
    },

    /** Whether someone who listens has had no picture yet. */
    get awaited(): boolean {
        return isAwaited && listeners.size > 0;
    },

    /** Calls `listener`, the only one of the track `key`, with each new picture; returns a function that stops it. */
    subscribe(key: string, listener: PictureListener): () => void {
        listeners.set(key, listener);
        isAwaited = true;
        return () => listeners.delete(key);
    },

    /** Hands out `image`, which has the picture of every track of `keys` in its cell. */
    publish(
        image: CanvasImageSource,
        cells: ReadonlyMap<string, PictureCell>,
    ): void {
        isAwaited = false;
        for (const [key, cell] of cells) {
            listeners.get(key)?.(image, cell);
        }
    },
};
