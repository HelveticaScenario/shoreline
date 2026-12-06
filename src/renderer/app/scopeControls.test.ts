import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { ScopeBufferKey } from '@modular/core';
import type { OscilloscopeView, ScopeView } from '../types/editor';
import { type ScopeChrome, createScopeChrome } from './scopeChrome';
import { ScopeControls } from './scopeControls';
import { ScopeViewRegistry } from './scopeViewRegistry';
import { createViewState } from './scopeViewState';

const synth = vi.hoisted(() => ({
    getScopes: vi.fn(() => Promise.resolve([])),
    setScopeTimebase: vi.fn(() => Promise.resolve()),
    setScopeTriggerThreshold: vi.fn(
        (_keys: unknown, _volts: number): Promise<void> => Promise.resolve(),
    ),
}));

vi.mock('../electronAPI', () => ({ default: { synthesizer: synth } }));

interface FakeElement {
    className: string;
    value: string;
    children: FakeElement[];
}

function makeElement(): FakeElement {
    const el = {
        appendChild(child: FakeElement) {
            el.children.push(child);
            return child;
        },
        children: [] as FakeElement[],
        className: '',
        dataset: {} as Record<string, string>,
        getContext: () => null,
        style: { setProperty: () => {} },
        textContent: '',
        title: '',
        value: '',
    };
    return el;
}

function findByClass(root: FakeElement, cls: string): FakeElement | null {
    if (root.className.split(' ').includes(cls)) {
        return root;
    }
    for (const child of root.children) {
        const found = findByClass(child, cls);
        if (found) {
            return found;
        }
    }
    return null;
}

const VIEW_KEY = 'scope:0';
const LANE_KEY = 'lane:0';
const BUFFER_KEYS = [{ moduleId: '$saw-1' }] as unknown as ScopeBufferKey[];

function scopeView(config: Partial<OscilloscopeView> = {}): ScopeView {
    return {
        decorationIndex: 0,
        file: 'buf',
        key: VIEW_KEY,
        laneKeys: [LANE_KEY],
        range: [-5, 5],
        split: null,
        ...config,
        pianoroll: undefined,
    };
}

/**
 * Mount a pane built from the default config and register it as
 * `ScopeCanvases.register` does, reusing any state the view already has.
 */
function mountPane(
    views: ScopeViewRegistry,
    controls: ScopeControls,
): ScopeChrome {
    const chrome = createScopeChrome(128, false, undefined, [-5, 5], false);
    chrome.onWriteConfig = () => {};
    views.panes.set(VIEW_KEY, {
        canvas: chrome.canvas,
        laneKeys: [LANE_KEY],
        viewKey: VIEW_KEY,
    });
    views.lastBufferKeys.set(VIEW_KEY, BUFFER_KEYS);
    let state = views.viewStates.get(VIEW_KEY);
    if (!state) {
        state = createViewState(views.scopeViews.get(VIEW_KEY));
        views.viewStates.set(VIEW_KEY, state);
    }
    controls.bindChrome(VIEW_KEY, chrome);
    views.syncViewChrome(VIEW_KEY, state);
    return chrome;
}

function rangeSelectValue(chrome: ScopeChrome): string | undefined {
    return findByClass(
        chrome.root as unknown as FakeElement,
        'scope-overlay-range',
    )?.value;
}

describe('ScopeControls', () => {
    beforeEach(() => {
        vi.stubGlobal('document', { createElement: () => makeElement() });
        vi.stubGlobal('performance', { now: () => 0 });
        synth.setScopeTriggerThreshold.mockClear();
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    test('a run whose code leaves out a range picked on the scope shows the code’s range', () => {
        const views = new ScopeViewRegistry();
        const controls = new ScopeControls(views, {
            draw: () => {},
            redrawLast: () => {},
        });
        views.setViews([scopeView()]);
        const first = mountPane(views, controls);

        first.onSelectRange?.([-2, 2]);
        first.onSelectTimebase?.(20);
        expect(views.viewStates.get(VIEW_KEY)?.range).toEqual([-2, 2]);

        // The source edit is undone and the patch re-runs: the new pane mounts
        // with the previous state before the run's views arrive.
        views.panes.delete(VIEW_KEY);
        const second = mountPane(views, controls);
        expect(rangeSelectValue(second)).toBe('v:2');

        views.setViews([scopeView()]);
        const state = views.viewStates.get(VIEW_KEY)!;
        expect(state.range).toEqual([-5, 5]);
        expect(state.rangeSettled).toBe(false);
        expect(state.timebaseOverride).toBeNull();
        expect(rangeSelectValue(second)).toBe('v:5');
    });

    test('a run that keeps the scope’s config keeps its live state', () => {
        const views = new ScopeViewRegistry();
        const controls = new ScopeControls(views, {
            draw: () => {},
            redrawLast: () => {},
        });
        views.setViews([scopeView()]);
        const chrome = mountPane(views, controls);
        chrome.onSelectRange?.([-2, 2]);
        const state = views.viewStates.get(VIEW_KEY)!;

        views.setViews([scopeView({ range: [-2, 2], rangeExplicit: true })]);
        expect(views.viewStates.get(VIEW_KEY)).toBe(state);
    });

    test('cancelling a trigger drag restores the threshold after the drag request lands', async () => {
        const views = new ScopeViewRegistry();
        const redrawLast = vi.fn();
        const controls = new ScopeControls(views, {
            draw: () => {},
            redrawLast,
        });
        views.setViews([scopeView({ triggerMode: 'trig' })]);
        const chrome = mountPane(views, controls);
        const state = views.viewStates.get(VIEW_KEY)!;

        let landDrag = () => {};
        const order: number[] = [];
        synth.setScopeTriggerThreshold.mockImplementationOnce(
            (_keys, volts) =>
                new Promise<void>((resolve) => {
                    landDrag = () => {
                        order.push(volts);
                        resolve();
                    };
                }),
        );
        synth.setScopeTriggerThreshold.mockImplementation((_keys, volts) => {
            order.push(volts);
            return Promise.resolve();
        });

        chrome.onDragTriggerThreshold?.(2);
        chrome.onCancelTriggerThreshold?.();
        expect(state.triggerThreshold).toBe(0);
        expect(state.triggerThresholdOverride).toBe(0);
        expect(redrawLast).toHaveBeenCalled();

        await Promise.resolve();
        expect(order).toEqual([]);
        landDrag();
        await vi.waitFor(() => expect(order).toEqual([2, 0]));
        await vi.waitFor(() =>
            expect(state.triggerThresholdOverride).toBeNull(),
        );
        expect(state.triggerThreshold).toBe(0);
        expect(state.dragStartThreshold).toBeNull();
    });
});
