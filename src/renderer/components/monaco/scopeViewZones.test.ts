/**
 * A view without an anchor — a null decorationIndex, or a tracked decoration
 * range that is empty or missing — has no line in the document, so it gets no
 * view zone and no registered canvas, never a zone at the top of the file.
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
    listeners: Record<string, ((e: { stopPropagation: () => void }) => void)[]>;
    addEventListener: (
        type: string,
        cb: (e: { stopPropagation: () => void }) => void,
    ) => void;
    appendChild: (child: FakeElement) => FakeElement;
}

function makeElement(): FakeElement {
    const children: FakeElement[] = [];
    const listeners: FakeElement['listeners'] = {};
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
        listeners,
        addEventListener: (type, cb) => {
            (listeners[type] ??= []).push(cb);
        },
        appendChild: (child) => {
            children.push(child);
            return child;
        },
    };
}

/**
 * Creates the zones of `views` in a fake editor whose decorations sit on the
 * given ranges, by index; returns the zones added, canvas keys registered, and
 * a layout-change emitter.
 */
function zonesFor(
    views: ScopeView[],
    ranges: (FakeRange | null)[] | null,
    layout = { contentWidth: 800, verticalScrollbarWidth: 8 },
) {
    const addedZones: editor.IViewZone[] = [];
    const layoutListeners: ((info: typeof layout) => void)[] = [];
    const registered: string[] = [];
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
    const scopeDecorations = ranges && {
        getRange: (index: number) => ranges[index] ?? null,
    };
    const handle = createScopeViewZones({
        editor: ed as never,
        monaco: {} as never,
        views,
        scopeDecorations: scopeDecorations as never,
        onRegisterScopeCanvas: (key) => registered.push(key),
    });
    return {
        addedZones,
        registered,
        handle,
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
    } as Partial<ScopeView> as ScopeView;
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
        const { addedZones, registered, handle } = zonesFor(
            [makeView('a', 0), makeView('b', 1)],
            [
                new FakeRange(3, 1, 3, 10),
                // Deleted `.scope()` call: the tracked range collapsed.
                new FakeRange(5, 4, 5, 4),
            ],
        );

        expect(addedZones).toHaveLength(1);
        expect(addedZones[0].afterLineNumber).toBe(3);
        expect(registered).toEqual(['a']);
        handle.dispose();
    });

    test('an anchorless view is skipped without shifting later views onto its decoration', () => {
        // 'b' has no anchor and owns no decoration; 'c' owns decoration 1
        // though its place among the views is 2.
        const { addedZones, registered, handle } = zonesFor(
            [makeView('a', 0), makeView('b', null), makeView('c', 1)],
            [new FakeRange(3, 1, 3, 10), new FakeRange(7, 1, 7, 10)],
        );

        expect(addedZones).toHaveLength(2);
        expect(addedZones[0].afterLineNumber).toBe(3);
        expect(addedZones[1].afterLineNumber).toBe(7);
        expect(registered).toEqual(['a', 'c']);
        handle.dispose();
    });

    test('a split view registers one canvas per lane in a single zone', () => {
        const view = (key: string, split: ScopeSplit | null): ScopeView => ({
            laneKeys: ['lane0', 'lane1', 'lane2'],
            decorationIndex: 0,
            file: 'buf',
            key,
            range: [-5, 5],
            split,
        });
        const line = [new FakeRange(3, 1, 3, 10)];

        const vertical = zonesFor([view('v', 'vertical')], line);
        expect(vertical.addedZones).toHaveLength(1);
        expect(vertical.addedZones[0].heightInPx).toBe(3 * 80 + 2 * 4);
        expect(vertical.registered).toEqual(['v#0', 'v#1', 'v#2']);
        vertical.handle.dispose();

        const horizontal = zonesFor([view('h', 'horizontal')], line);
        expect(horizontal.addedZones).toHaveLength(1);
        expect(horizontal.addedZones[0].heightInPx).toBe(80);
        expect(horizontal.registered).toEqual(['h#0', 'h#1', 'h#2']);
        horizontal.handle.dispose();
    });

    test('a null decoration collection creates no zones at all', () => {
        const { addedZones, registered, handle } = zonesFor(
            [makeView('a', 0), makeView('b', 1)],
            null,
        );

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

        const { addedZones, emitLayout, handle } = zonesFor(
            [pianorollView],
            ranges,
            { contentWidth: 800, verticalScrollbarWidth: 8 },
        );

        expect(addedZones).toHaveLength(1);
        const zone = addedZones[0];
        expect(zone.suppressMouseDown).toBe(false);
        expect(zone.domNode.style.zIndex).toBe('10');
        expect(zone.domNode.style.position).toBe('relative');
        expect(zone.domNode.style.pointerEvents).toBe('auto');
        const dom = zone.domNode as unknown as FakeElement;
        for (const eventType of ['mousedown', 'pointerdown']) {
            const stopPropagation = vi.fn();
            expect(dom.listeners[eventType]).toHaveLength(1);
            dom.listeners[eventType][0]({ stopPropagation });
            expect(stopPropagation).toHaveBeenCalledOnce();
        }
        const layout = dom.children[0];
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
