/**
 * A view without an anchor — a null decorationIndex, or a tracked decoration
 * range that is empty or missing — has no line in the document, so it gets no
 * view zone and no registered canvas, never a zone at the top of the file.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { editor } from 'monaco-editor';
import { chromeOf } from '../../app/pianoroll/pianorollChrome';
import { createScopeViewZones } from './scopeViewZones';
import type { ScopeSplit } from '@modular/core';
import {
    DEFAULT_SCOPE_HEIGHT,
    DEFAULT_SPLIT_PANE_HEIGHT,
    SCOPE_GROUP_BAR_HEIGHT,
    SCOPE_SPLIT_GAP,
} from '../../../shared/dsl/scopeConstants';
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
        expect(vertical.addedZones[0].heightInPx).toBe(
            SCOPE_GROUP_BAR_HEIGHT +
                3 * DEFAULT_SPLIT_PANE_HEIGHT +
                2 * SCOPE_SPLIT_GAP,
        );
        expect(vertical.registered).toEqual(['v#0', 'v#1', 'v#2']);
        vertical.handle.dispose();

        const horizontal = zonesFor([view('h', 'horizontal')], line);
        expect(horizontal.addedZones).toHaveLength(1);
        // 1-row split compensates for the fixed header bar so total height matches single-pane default.
        expect(horizontal.addedZones[0].heightInPx).toBe(DEFAULT_SCOPE_HEIGHT);
        expect(horizontal.registered).toEqual(['h#0', 'h#1', 'h#2']);
        horizontal.handle.dispose();

        const stereoView: ScopeView = {
            decorationIndex: 0,
            file: 'buf',
            key: 'st',
            laneKeys: ['l0:0', 'l0:1', 'l1:0', 'l1:1'],
            laneRows: [
                [
                    { laneKey: 'l0:0', sideLabel: 'L' },
                    { laneKey: 'l0:1', sideLabel: 'R' },
                ],
                [
                    { laneKey: 'l1:0', sideLabel: 'L' },
                    { laneKey: 'l1:1', sideLabel: 'R' },
                ],
            ],
            range: [-5, 5],
            split: 'stereo',
        };
        const stereo = zonesFor([stereoView], line);
        expect(stereo.addedZones).toHaveLength(1);
        expect(stereo.addedZones[0].heightInPx).toBe(
            SCOPE_GROUP_BAR_HEIGHT +
                2 * DEFAULT_SPLIT_PANE_HEIGHT +
                SCOPE_SPLIT_GAP,
        );
        expect(stereo.registered).toEqual(['st#0', 'st#1', 'st#2', 'st#3']);
        stereo.handle.dispose();

        // Explicit total height on multi-row split keeps header fixed and divides remaining space equally.
        const stretched = zonesFor(
            [{ ...stereoView, height: 300, key: 'st-tall' }],
            line,
        );
        expect(stretched.addedZones).toHaveLength(1);
        expect(stretched.addedZones[0].heightInPx).toBe(300);
        stretched.handle.dispose();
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
    test('a pianoroll redraws whenever its canvas backing store resizes', () => {
        const observers: { callback: () => void; targets: unknown[] }[] = [];
        vi.stubGlobal(
            'ResizeObserver',
            class {
                targets: unknown[] = [];
                constructor(callback: () => void) {
                    observers.push({ callback, targets: this.targets });
                }
                observe(target: unknown) {
                    this.targets.push(target);
                }
                unobserve() {}
                disconnect() {}
            },
        );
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
        const { handle } = zonesFor(
            [pianorollView],
            [new FakeRange(2, 1, 2, 12)],
        );
        const zonesObserver = observers.at(-1)!;
        const canvas = zonesObserver.targets[0] as HTMLCanvasElement & {
            clientWidth: number;
        };
        const roll = chromeOf(canvas)!;
        roll.onResize = vi.fn();

        canvas.clientWidth = 400;
        zonesObserver.callback();
        expect(roll.onResize).toHaveBeenCalledOnce();

        zonesObserver.callback();
        expect(roll.onResize).toHaveBeenCalledOnce();

        handle.dispose();
    });
});
