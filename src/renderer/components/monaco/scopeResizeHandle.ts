import { clampScopeHeight } from '../../../shared/dsl/scopeConstants';

interface ScopeResizeHandleParams {
    /** The zone node, marked `data-resizing` while a drag is live. */
    container: HTMLElement;
    currentHeight: () => number;
    minHeight: number;
    maxHeight: number;
    defaultHeight: number;
    /** Resize the zone live, without touching the code. */
    applyHeight: (height: number) => void;
    /** Write a settled height back to the code. */
    commitHeight: (height: number) => void;
}

/**
 * A bottom drag handle that resizes a scope zone live and writes `height`
 * into its `.scope(...)` call on release, so a drag never tears the zone
 * down mid-stretch. Double-click resets the default height. `cancel` ends
 * a live drag without writing.
 */
export function createScopeResizeHandle({
    container,
    currentHeight,
    minHeight,
    maxHeight,
    defaultHeight,
    applyHeight,
    commitHeight,
}: ScopeResizeHandleParams): { element: HTMLElement; cancel: () => void } {
    const element = document.createElement('div');
    element.className = 'scope-resize-handle';
    element.title = 'Drag to resize scope height (double-click to reset)';

    let activeMove: ((e: MouseEvent) => void) | null = null;
    let activeUp: (() => void) | null = null;
    let activeBlur: (() => void) | null = null;

    const stopDrag = (flush: boolean) => {
        if (!activeMove && !activeUp && !activeBlur) {
            return;
        }
        if (activeMove && typeof window !== 'undefined') {
            window.removeEventListener('mousemove', activeMove);
            activeMove = null;
        }
        if (activeUp && typeof window !== 'undefined') {
            window.removeEventListener('mouseup', activeUp);
            activeUp = null;
        }
        if (activeBlur && typeof window !== 'undefined') {
            window.removeEventListener('blur', activeBlur);
            activeBlur = null;
        }
        container.dataset.resizing = 'false';
        if (typeof document !== 'undefined' && document.body) {
            document.body.style.cursor = '';
        }
        if (flush) {
            commitHeight(currentHeight());
        }
    };

    element.addEventListener?.('mousedown', (e: MouseEvent) => {
        if (e.button !== 0) {
            return;
        }
        e.preventDefault();
        e.stopPropagation();
        stopDrag(false);

        const startY = e.clientY;
        const startHeight = currentHeight();
        let moved = false;

        container.dataset.resizing = 'true';
        if (typeof document !== 'undefined' && document.body) {
            document.body.style.cursor = 'ns-resize';
        }

        activeMove = (moveEvent: MouseEvent) => {
            const nextH = clampScopeHeight(
                startHeight + moveEvent.clientY - startY,
                minHeight,
                maxHeight,
            );
            if (nextH !== currentHeight()) {
                moved = true;
                applyHeight(nextH);
            }
        };
        activeUp = () => {
            stopDrag(moved);
        };
        activeBlur = () => {
            stopDrag(false);
        };

        if (typeof window !== 'undefined') {
            window.addEventListener('mousemove', activeMove);
            window.addEventListener('mouseup', activeUp);
            window.addEventListener('blur', activeBlur);
        }
    });

    element.addEventListener?.('dblclick', (e: MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        applyHeight(defaultHeight);
        commitHeight(defaultHeight);
    });

    return { cancel: () => stopDrag(false), element };
}
