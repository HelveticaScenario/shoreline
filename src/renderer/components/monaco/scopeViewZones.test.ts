/**
 * Tests for scope view zone creation. A view without an anchor — a null
 * decorationIndex, or a tracked decoration range that is empty or missing —
 * has no anchor line in the document, so it must get no view zone and no
 * registered canvas — matching the removal path in repositionZones — rather
 * than a zone anchored at the top of the file.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { editor } from 'monaco-editor';
import { createScopeViewZones } from './scopeViewZones';
import type { ScopeSplit } from '@modular/core';
import type { ScopeView } from '../../types/editor';

class FakeRange {
    constructor(
        public startLineNumber: number,
        public startColumn: number,
        public endLineNumber: number,
        public endColumn: number,
    ) {}
    isEmpty(): boolean {
        return (
            this.startLineNumber === this.endLineNumber &&
            this.startColumn === this.endColumn
        );
    }
}

interface FakeElement {
    style: Record<string, string> & {
        setProperty: (k: string, v: string) => void;
    };
    dataset: Record<string, string>;
    className: string;
    clientWidth: number;
    width: number;
    height: number;
    children: FakeElement[];
    appendChild: (child: FakeElement) => FakeElement;
}

function makeElement(): FakeElement {
    const children: FakeElement[] = [];
    return {
        style: {
            setProperty: () => {},
        } as unknown as Record<string, string> & {
            setProperty: (k: string, v: string) => void;
        },
        dataset: {},
        className: '',
        clientWidth: 0,
        width: 0,
        height: 0,
        children,
        appendChild: (child) => {
            children.push(child);
            return child;
        },
    };
}

function makeEditor(layout = { contentWidth: 800, verticalScrollbarWidth: 8 }) {
    const addedZones: editor.IViewZone[] = [];
    const layoutListeners: ((info: typeof layout) => void)[] = [];
    const ed = {
        getLayoutInfo: () => layout,
        changeViewZones: (
            cb: (accessor: {
                addZone: (z: editor.IViewZone) => string;
                removeZone: (id: string) => void;
                layoutZone: (id: string) => void;
            }) => void,
        ) => {
            cb({
                addZone: (z) => {
                    addedZones.push(z);
                    return `z${addedZones.length}`;
                },
                removeZone: () => {},
                layoutZone: () => {},
            });
        },
        onDidLayoutChange: (cb: (info: typeof layout) => void) => {
            layoutListeners.push(cb);
            return { dispose: () => {} };
        },
    };
    return {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        editor: ed as any,
        addedZones,
        emitLayout: (next: typeof layout) =>
            layoutListeners.forEach((cb) => cb(next)),
    };
}

function makeView(key: string, decorationIndex: number | null): ScopeView {
    return {
        laneKeys: [key],
        decorationIndex,
        file: 'buf',
        key,
        range: [-5, 5],
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any;
}

function makeDecorations(rangesByIndex: (FakeRange | null)[]) {
    return {
        getRange: (index: number) => rangesByIndex[index] ?? null,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any;
}

describe('createScopeViewZones', () => {
    beforeEach(() => {
        vi.stubGlobal('document', { createElement: () => makeElement() });
        vi.stubGlobal(
            'ResizeObserver',
            class {
                observe() {}
                unobserve() {}
                disconnect() {}
            },
        );
    });
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    test('a view with a collapsed decoration range gets no zone and no canvas', () => {
        const { editor, addedZones } = makeEditor();
        const registered: string[] = [];

        const handle = createScopeViewZones({
            editor,
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            monaco: {} as any,
            views: [makeView('a', 0), makeView('b', 1)],
            scopeDecorations: makeDecorations([
                new FakeRange(3, 1, 3, 10),
                // Deleted `.scope()` call: the tracked range collapsed.
                new FakeRange(5, 4, 5, 4),
            ]),
            onRegisterScopeCanvas: (key) => registered.push(key),
        });

        expect(addedZones).toHaveLength(1);
        expect(addedZones[0].afterLineNumber).toBe(3);
        expect(registered).toEqual(['a']);

        handle.dispose();
    });

    test('an anchorless view is skipped without shifting later views onto its decoration', () => {
        const { editor, addedZones } = makeEditor();
        const registered: string[] = [];

        // 'b' has no anchor (unresolvable call site) and owns no decoration;
        // 'c' owns decoration index 1 and must resolve to it even though the
        // views array positions no longer line up with decoration indexes.
        const handle = createScopeViewZones({
            editor,
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            monaco: {} as any,
            views: [makeView('a', 0), makeView('b', null), makeView('c', 1)],
            scopeDecorations: makeDecorations([
                new FakeRange(3, 1, 3, 10),
                new FakeRange(7, 1, 7, 10),
            ]),
            onRegisterScopeCanvas: (key) => registered.push(key),
        });

        expect(addedZones).toHaveLength(2);
        expect(addedZones[0].afterLineNumber).toBe(3);
        expect(addedZones[1].afterLineNumber).toBe(7);
        expect(registered).toEqual(['a', 'c']);

        handle.dispose();
    });

    test('a split view registers one canvas per lane in a single zone', () => {
        const { editor, addedZones } = makeEditor();
        const registered: string[] = [];
        const view = (key: string, split: ScopeSplit | null): ScopeView => ({
            laneKeys: ['lane0', 'lane1', 'lane2'],
            decorationIndex: 0,
            file: 'buf',
            key,
            range: [-5, 5],
            split,
        });

        const vertical = createScopeViewZones({
            editor,
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            monaco: {} as any,
            views: [view('v', 'vertical')],
            scopeDecorations: makeDecorations([new FakeRange(3, 1, 3, 10)]),
            onRegisterScopeCanvas: (key) => registered.push(key),
        });
        expect(addedZones).toHaveLength(1);
        expect(addedZones[0].heightInPx).toBe(3 * 80 + 2 * 4);
        expect(registered).toEqual(['v#0', 'v#1', 'v#2']);
        vertical.dispose();

        const horizontal = createScopeViewZones({
            editor,
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            monaco: {} as any,
            views: [view('h', 'horizontal')],
            scopeDecorations: makeDecorations([new FakeRange(3, 1, 3, 10)]),
            onRegisterScopeCanvas: (key) => registered.push(key),
        });
        expect(addedZones).toHaveLength(2);
        expect(addedZones[1].heightInPx).toBe(80);
        expect(registered.slice(3)).toEqual(['h#0', 'h#1', 'h#2']);
        horizontal.dispose();
    });

    test('a null decoration collection creates no zones at all', () => {
        const { editor, addedZones } = makeEditor();
        const registered: string[] = [];

        const handle = createScopeViewZones({
            editor,
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            monaco: {} as any,
            views: [makeView('a', 0), makeView('b', 1)],
            scopeDecorations: null,
            onRegisterScopeCanvas: (key) => registered.push(key),
        });

        expect(addedZones).toHaveLength(0);
        expect(registered).toEqual([]);

        handle.dispose();
    });

    test('pianoroll zones sit above view-lines, subtract verticalScrollbarWidth, and clean up on removal', () => {
        const unobserved: unknown[] = [];
        vi.stubGlobal(
            'ResizeObserver',
            class {
                observe() {}
                unobserve(target: unknown) {
                    unobserved.push(target);
                }
                disconnect() {}
            },
        );
        const { editor, addedZones, emitLayout } = makeEditor({
            contentWidth: 800,
            verticalScrollbarWidth: 8,
        });
        const ranges: (FakeRange | null)[] = [new FakeRange(2, 1, 2, 12)];
        const pianorollView: ScopeView = {
            decorationIndex: 0,
            file: 'buf',
            key: 'pianoroll:0:$cycle-1',
            pianoroll: {
                color: 'single',
                history: 4,
                kind: 'pattern',
                lanes: 2,
                moduleId: '$cycle-1',
                pattern: null,
                range: null,
                trace: false,
            },
        };

        const handle = createScopeViewZones({
            editor,
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            monaco: {} as any,
            views: [pianorollView],
            scopeDecorations: makeDecorations(ranges),
        });

        expect(addedZones).toHaveLength(1);
        const zone = addedZones[0];
        expect(zone.suppressMouseDown).toBe(true);
        expect(zone.domNode.style.zIndex).toBe('10');
        expect(zone.domNode.style.position).toBe('relative');
        expect(zone.domNode.style.pointerEvents).toBe('auto');
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const layout = (zone.domNode as any).children[0];
        expect(layout.style.width).toBe('792px');

        emitLayout({ contentWidth: 600, verticalScrollbarWidth: 8 });
        expect(layout.style.width).toBe('592px');

        // Collapse the decoration -> repositionZones removes the zone, stops
        // observing its canvas, and stops mutating the detached layout width.
        ranges[0] = new FakeRange(2, 1, 2, 1);
        handle.repositionZones();
        expect(unobserved).toHaveLength(1);

        emitLayout({ contentWidth: 500, verticalScrollbarWidth: 8 });
        expect(layout.style.width).toBe('592px');

        handle.dispose();
    });
});
