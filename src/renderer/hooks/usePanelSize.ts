import { useLayoutEffect, useRef } from 'react';
import { type LayoutChangedMeta, usePanelRef } from 'react-resizable-panels';

interface PanelSizeOptions {
    /** The size to hold, in pixels. */
    size: number;
    /** A closed panel keeps no room. */
    open?: boolean;
    /** Called with the size the user dragged the panel to. */
    onSizeChange: (size: number) => void;
    /** Changes whenever the group lays its panels out afresh. */
    layoutKey?: string;
}

/**
 * Holds one panel of a resizable group at a size in pixels. A group too small
 * for it squeezes the panel, which returns to its size once there is room.
 * The refs go on the group (`elementRef`) and the panel (`panelRef`).
 */
export function usePanelSize({
    size,
    open = true,
    onSizeChange,
    layoutKey,
}: PanelSizeOptions) {
    const groupRef = useRef<HTMLDivElement>(null);
    const panelRef = usePanelRef();

    // The group keeps the squeezed size when it is asked for one that doesn't
    // fit, so the size is applied again each time the group's own changes.
    useLayoutEffect(() => {
        const group = groupRef.current;
        if (!group) return;
        const apply = () => {
            if (open) panelRef.current?.resize(size);
            else panelRef.current?.collapse();
        };
        apply();
        const observer = new ResizeObserver(apply);
        observer.observe(group);
        return () => observer.disconnect();
    }, [size, open, layoutKey, panelRef]);

    // Called once a drag ends, with its last size on screen.
    const onLayoutChanged = (_: unknown, meta: LayoutChangedMeta) => {
        const panel = panelRef.current;
        if (!meta.isUserInteraction || !panel) return;
        onSizeChange(Math.round(panel.getSize().inPixels));
    };

    return { groupRef, panelRef, onLayoutChanged };
}
