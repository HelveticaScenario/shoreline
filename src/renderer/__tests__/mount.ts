/** Shows React elements in the document for one test at a time. */
import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach } from 'vitest';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root | null = null;

/** Renders `element` over what the test has shown so far. */
export function mount(element: ReactElement): HTMLElement {
    if (!root) {
        const container = document.createElement('div');
        root = createRoot(document.body.appendChild(container));
    }
    act(() => root!.render(element));
    return document.body.lastElementChild as HTMLElement;
}

export function unmount(): void {
    act(() => root?.unmount());
    root = null;
    document.body.replaceChildren();
}

afterEach(unmount);
