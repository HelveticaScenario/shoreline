/**
 * A height drag that ends without a release, such as the window losing focus,
 * leaves the zone at the height the code holds.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createScopeResizeHandle } from './scopeResizeHandle';

type Listener = (e: Partial<MouseEvent>) => void;

function listenerHost() {
    const listeners: Record<string, Listener[]> = {};
    return {
        addEventListener: (type: string, cb: Listener) => {
            (listeners[type] ??= []).push(cb);
        },
        emit: (type: string, e: Partial<MouseEvent> = {}) => {
            for (const cb of [...(listeners[type] ?? [])]) {
                cb(e);
            }
        },
        removeEventListener: (type: string, cb: Listener) => {
            listeners[type] = (listeners[type] ?? []).filter((l) => l !== cb);
        },
    };
}

describe('createScopeResizeHandle', () => {
    let win: ReturnType<typeof listenerHost>;
    let element: ReturnType<typeof listenerHost> & {
        className: string;
        title: string;
    };

    beforeEach(() => {
        win = listenerHost();
        element = { ...listenerHost(), className: '', title: '' };
        vi.stubGlobal('window', win);
        vi.stubGlobal('document', { createElement: () => element });
    });
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    function makeHandle() {
        let height = 120;
        const applyHeight = vi.fn((h: number) => {
            height = h;
        });
        const commitHeight = vi.fn();
        createScopeResizeHandle({
            applyHeight,
            commitHeight,
            container: { dataset: {} } as HTMLElement,
            currentHeight: () => height,
            defaultHeight: 120,
            maxHeight: 400,
            minHeight: 60,
        });
        const drag = (dy: number) => {
            element.emit('mousedown', {
                button: 0,
                clientY: 0,
                preventDefault: () => {},
                stopPropagation: () => {},
            });
            win.emit('mousemove', { clientY: dy });
        };
        return { applyHeight, commitHeight, drag, height: () => height };
    }

    test('releasing the drag writes the dragged height', () => {
        const { commitHeight, drag, height } = makeHandle();
        drag(40);
        win.emit('mouseup');
        expect(height()).toBe(160);
        expect(commitHeight).toHaveBeenCalledWith(160);
    });

    test('losing focus mid-drag restores the height the drag started from', () => {
        const { commitHeight, drag, height } = makeHandle();
        drag(40);
        win.emit('blur');
        expect(height()).toBe(120);
        expect(commitHeight).not.toHaveBeenCalled();
    });
});
