import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { ScopeBufferKey } from '@modular/core';
import type { ScopeIpcUpdate } from '../../shared/ipcTypes';
import type { OscilloscopeView, ScopeView } from '../types/editor';
import { ScopeChrome } from './scopeChrome';
import type { ScopeControlHandlers } from './scopeChromeDom';
import { ScopeControls } from './scopeControls';
import { ScopeViewRegistry } from './scopeViewRegistry';

const synth = vi.hoisted(() => ({
    getScopes: vi.fn(() => Promise.resolve([])),
    updateScope: vi.fn(
        (_keys: unknown, _update: ScopeIpcUpdate): Promise<void> =>
            Promise.resolve(),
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
        addEventListener: () => {},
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
): { chrome: ScopeChrome; handlers: ScopeControlHandlers } {
    const chrome = new ScopeChrome({
        flex: false,
        heightPx: 128,
        initialRange: [-5, 5],
        onWriteConfig: () => {},
        rangeExplicit: false,
    });
    const state = views.addPane({
        canvas: chrome.canvas,
        chrome,
        key: VIEW_KEY,
        laneKeys: [LANE_KEY],
        viewKey: VIEW_KEY,
    });
    views.panes.get(VIEW_KEY)!.lastBufferKeys = BUFFER_KEYS;
    const handlers = controls.bind(VIEW_KEY, chrome);
    views.syncViewChrome(VIEW_KEY, state);
    return { chrome, handlers };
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
        synth.updateScope.mockClear();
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

        first.handlers.onSelectRange([-2, 2]);
        first.handlers.onSelectTimebase(20);
        expect(views.getState(VIEW_KEY)?.range).toEqual([-2, 2]);

        // The source edit is undone and the patch re-runs: the new pane mounts
        // with the previous state before the run's views arrive.
        views.removePane(VIEW_KEY);
        const second = mountPane(views, controls);
        expect(rangeSelectValue(second.chrome)).toBe('v:2');

        views.setViews([scopeView()]);
        const state = views.getState(VIEW_KEY)!;
        expect(state.range).toEqual([-5, 5]);
        expect(state.rangeSettled).toBe(false);
        expect(state.timebaseOverride).toBeNull();
        expect(rangeSelectValue(second.chrome)).toBe('v:5');
    });

    test('a run that keeps the scope’s config keeps its live state', () => {
        const views = new ScopeViewRegistry();
        const controls = new ScopeControls(views, {
            draw: () => {},
            redrawLast: () => {},
        });
        views.setViews([scopeView()]);
        const { handlers } = mountPane(views, controls);
        handlers.onSelectRange([-2, 2]);
        const state = views.getState(VIEW_KEY)!;

        views.setViews([scopeView({ range: [-2, 2], rangeExplicit: true })]);
        expect(views.getState(VIEW_KEY)).toBe(state);
    });

    test('cancelling a trigger drag restores the threshold after the drag request lands', async () => {
        const views = new ScopeViewRegistry();
        const redrawLast = vi.fn();
        const controls = new ScopeControls(views, {
            draw: () => {},
            redrawLast,
        });
        views.setViews([scopeView({ triggerMode: 'trig' })]);
        const { handlers } = mountPane(views, controls);
        const state = views.getState(VIEW_KEY)!;

        let landDrag = () => {};
        const order: number[] = [];
        synth.updateScope.mockImplementationOnce(
            (_keys, update) =>
                new Promise<void>((resolve) => {
                    landDrag = () => {
                        order.push(update.triggerThreshold!);
                        resolve();
                    };
                }),
        );
        synth.updateScope.mockImplementation((_keys, update) => {
            order.push(update.triggerThreshold!);
            return Promise.resolve();
        });

        handlers.onDragTriggerThreshold(2);
        handlers.onCancelTriggerThreshold();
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
