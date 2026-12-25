import { type RefObject, useCallback, useState } from 'react';
import type {
    Layout,
    LayoutChangedMeta,
    PanelImperativeHandle,
} from 'react-resizable-panels';

type PanelRef = RefObject<PanelImperativeHandle | null>;
type LayoutChangedHandler = (layout: Layout, meta: LayoutChangedMeta) => void;

/**
 * An `onLayoutChanged` for a panel's group that reports the panel's size in
 * pixels when the user finishes a drag.
 */
export function useResizeEnd(
    panelRef: PanelRef,
    onResizeEnd: (size: number) => void,
): LayoutChangedHandler {
    return (_, { isUserInteraction }) => {
        if (!isUserInteraction) return;
        // The new layout reaches the DOM after this callback, so the size is
        // read on the next frame.
        requestAnimationFrame(() => {
            const size = panelRef.current?.getSize().inPixels;
            if (size) onResizeEnd(Math.round(size));
        });
    };
}

function readStoredSize(storageKey: string): number | null {
    try {
        const stored = Number(window.localStorage.getItem(storageKey));
        if (stored > 0) return stored;
    } catch {}
    return null;
}

function writeStoredSize(storageKey: string, size: number): void {
    try {
        window.localStorage.setItem(storageKey, String(size));
    } catch {}
}

interface StoredPanelSize {
    /** The panel's `defaultSize`: the size it mounts with. */
    defaultSize: number;
    /** Goes on the panel's group, and saves the sizes the user drags to. */
    onLayoutChanged: LayoutChangedHandler;
    /** Resizes the panel to its stored size. Stable across renders. */
    restore: () => void;
    /** Resizes the panel to `fallback` and stores that. */
    reset: () => void;
}

/**
 * A panel's size in pixels, remembered in localStorage across launches, with
 * `fallback` until the user sets one.
 */
export function useStoredPanelSize(
    storageKey: string,
    fallback: number,
    panelRef: PanelRef,
): StoredPanelSize {
    const [defaultSize] = useState(
        () => readStoredSize(storageKey) ?? fallback,
    );
    const restore = useCallback(() => {
        panelRef.current?.resize(readStoredSize(storageKey) ?? fallback);
    }, [storageKey, fallback, panelRef]);
    const reset = () => {
        writeStoredSize(storageKey, fallback);
        panelRef.current?.resize(fallback);
    };
    const onLayoutChanged = useResizeEnd(panelRef, (size) =>
        writeStoredSize(storageKey, size),
    );

    return { defaultSize, onLayoutChanged, restore, reset };
}
