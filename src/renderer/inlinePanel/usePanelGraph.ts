import { useRef, useState } from 'react';

import { useElementWidth } from './useElementWidth';

/** The elements of a panel with a graph, and the node the pointer is over. */
export function usePanelGraph() {
    const rootRef = useRef<HTMLDivElement>(null);
    const wrapRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const width = useElementWidth(wrapRef);
    const [hovered, setHovered] = useState<number | null>(null);
    return { canvasRef, hovered, rootRef, setHovered, width, wrapRef };
}
