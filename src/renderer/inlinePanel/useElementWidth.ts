import { type RefObject, useEffect, useState } from 'react';

/** The element's whole-pixel client width, 0 until it is first measured. */
export function useElementWidth(ref: RefObject<HTMLElement | null>): number {
    const [width, setWidth] = useState(0);
    useEffect(() => {
        const element = ref.current;
        if (!element) {
            return;
        }
        const observer = new ResizeObserver(() => {
            setWidth(Math.floor(element.clientWidth));
        });
        observer.observe(element);
        return () => observer.disconnect();
    }, [ref]);
    return width;
}
