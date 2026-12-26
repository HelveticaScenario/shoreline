import { useLayoutEffect, useState } from 'react';

/** Runs `measure` now and whenever `element` changes size. */
function observeSize(element: HTMLElement, measure: () => void) {
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
}

/**
 * The row height and indent the stylesheet sets, in pixels: 0 until the
 * explorer first shows. A hidden explorer measures 0, which is ignored, so the
 * tree stays as it is while the sidebar is closed.
 */
export function useRowMetrics() {
    const [probe, setProbe] = useState<HTMLDivElement | null>(null);
    const [metrics, setMetrics] = useState({ indent: 0, rowHeight: 0 });
    useLayoutEffect(() => {
        if (!probe) return;
        return observeSize(probe, () => {
            const { offsetHeight, offsetWidth } = probe;
            if (offsetHeight > 0) {
                setMetrics({ indent: offsetWidth, rowHeight: offsetHeight });
            }
        });
    }, [probe]);
    return [setProbe, metrics] as const;
}

/** The content-box size of the element the returned setter is given, or the
 *  size it last had while it is hidden. */
export function useElementSize() {
    const [element, setElement] = useState<HTMLDivElement | null>(null);
    const [size, setSize] = useState({ height: 0, width: 0 });
    useLayoutEffect(() => {
        if (!element) return;
        return observeSize(element, () => {
            const { clientHeight, clientWidth } = element;
            if (clientHeight > 0 && clientWidth > 0) {
                setSize({ height: clientHeight, width: clientWidth });
            }
        });
    }, [element]);
    return [setElement, element, size] as const;
}
