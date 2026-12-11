/**
 * A grid controller as the grid views see it: a rectangle of keys, each with
 * a light. Views draw whole frames of levels; a surface sends what changed.
 */

export interface GridSurface {
    readonly cols: number;
    readonly rows: number;
    /** Lights at 16 levels; otherwise each light is on (level 8 or more) or
     *  off. */
    readonly varibright: boolean;
    /** Light the grid: `levels[y * cols + x]`, each 0–15. */
    draw(levels: Uint8Array): void;
    /** Calls `onKey` for each press (`down`) and release, until the returned
     *  function is called. */
    keys(onKey: (x: number, y: number, down: boolean) => void): () => void;
}

export type { GridDeviceInfo } from '../../shared/grid/devices';
