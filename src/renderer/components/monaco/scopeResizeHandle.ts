import { clampScopeHeight } from '../../../shared/dsl/scopeConstants';
import { attachWindowDrag } from '../../app/scopeChromeDom';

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

    let startY = 0;
    let startHeight = 0;
    let moved = false;

    const cancel = attachWindowDrag(element, {
        onEnd: (committed) => {
            container.dataset.resizing = 'false';
            if (typeof document !== 'undefined' && document.body) {
                document.body.style.cursor = '';
            }
            if (committed && moved) {
                commitHeight(currentHeight());
            } else if (!committed && moved) {
                applyHeight(startHeight);
            }
        },
        onMove: (moveEvent) => {
            const nextH = clampScopeHeight(
                startHeight + moveEvent.clientY - startY,
                minHeight,
                maxHeight,
            );
            if (nextH !== currentHeight()) {
                moved = true;
                applyHeight(nextH);
            }
        },
        onStart: (e) => {
            startY = e.clientY;
            startHeight = currentHeight();
            moved = false;
            container.dataset.resizing = 'true';
            if (typeof document !== 'undefined' && document.body) {
                document.body.style.cursor = 'ns-resize';
            }
        },
    });

    element.addEventListener?.('dblclick', (e: MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        applyHeight(defaultHeight);
        commitHeight(defaultHeight);
    });

    return { cancel, element };
}
