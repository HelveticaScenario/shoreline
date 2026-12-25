import type { ReactElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';

/**
 * Renders a scope's React controls into `container`, a node inside a Monaco
 * view zone, until the returned call.
 */
export function mountScopeControls(
    container: HTMLElement,
    controls: ReactElement,
): () => void {
    container.addEventListener('pointerdown', (e) => e.stopPropagation());
    container.addEventListener('mousedown', (e) => {
        // Monaco must not move the cursor, nor the code lose the focus.
        e.stopPropagation();
        e.preventDefault();
    });
    const root = createRoot(container);
    let mounted = true;
    // Zones are built and removed inside React effects, where a root can
    // neither render nor unmount synchronously. A microtask still runs before
    // the zone is painted.
    queueMicrotask(() => {
        if (mounted) {
            flushSync(() => root.render(controls));
        }
    });
    return () => {
        mounted = false;
        queueMicrotask(() => root.unmount());
    };
}
