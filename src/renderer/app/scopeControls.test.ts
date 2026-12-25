// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { ScopeBufferKey, ScopeStats } from '@modular/core';
import type { ScopeConfigPatch } from '@shoreline/lang';
import type { ScopeIpcUpdate } from '../../shared/ipcTypes';
import type { OscilloscopeView, ScopeView } from '../types/editor';
import { ScopeChrome } from './scopeChrome';
import type { ScopeControlHandlers } from './scopeChromeDom';
import { ScopeControls } from './scopeControls';
import { ScopeGroupBar } from './scopeGroupBar';
import { drawScopeFrames } from './scopeFrameRenderer';
import type { ScopeFrames } from './scopeFrames';
import { ScopeViewRegistry } from './scopeViewRegistry';
import type { ScopeZoneHeight } from './scopeViewState';

const synth = vi.hoisted(() => ({
    autoScaleScope: vi.fn(() => Promise.resolve({})),
    getScopes: vi.fn(() => Promise.resolve([])),
    updateScope: vi.fn(
        (_keys: unknown, _update: ScopeIpcUpdate): Promise<void> =>
            Promise.resolve(),
    ),
}));

vi.mock('../electronAPI', () => ({ default: { synthesizer: synth } }));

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
    onWriteConfig: (patch: ScopeConfigPatch) => void = () => {},
    zoneHeight?: ScopeZoneHeight,
): { chrome: ScopeChrome; handlers: ScopeControlHandlers } {
    const chrome = new ScopeChrome({
        flex: false,
        heightPx: 128,
        initialRange: [-5, 5],
        onWriteConfig,
    });
    const state = views.addPane({
        canvas: chrome.canvas,
        chrome,
        key: VIEW_KEY,
        laneKeys: [LANE_KEY],
        viewKey: VIEW_KEY,
        zoneHeight,
    });
    views.panes.get(VIEW_KEY)!.lastBufferKeys = BUFFER_KEYS;
    const handlers = controls.bind(VIEW_KEY, chrome);
    views.syncViewChrome(VIEW_KEY, state);
    return { chrome, handlers };
}

/** The range the pane's dropdown shows, once React has drawn it. */
async function shownRange(chrome: ScopeChrome): Promise<string | undefined> {
    await Promise.resolve();
    return chrome.root.querySelector('.scope-overlay-range')?.textContent;
}

/** Let React draw, then the text of `selector` in `root`, if it is there. */
async function shownText(
    root: HTMLElement,
    selector: string,
): Promise<string | undefined> {
    await Promise.resolve();
    return root.querySelector(selector)?.textContent;
}

async function click(root: ParentNode, selector: string): Promise<void> {
    await Promise.resolve();
    root.querySelector<HTMLElement>(selector)!.click();
    await Promise.resolve();
}

/** The labels a dropdown offers, leaving it open. */
async function openMenu(
    root: HTMLElement,
    selector: string,
): Promise<string[]> {
    await act(() => click(root, selector));
    return menuOptions().map((option) => option.textContent);
}

async function pick(
    root: HTMLElement,
    selector: string,
    label: string,
): Promise<void> {
    await openMenu(root, selector);
    const option = menuOptions().find((el) => el.textContent === label)!;
    await act(async () => {
        // The menu ignores a click that was not pressed on the option.
        option.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
        option.click();
    });
    expect(menuOptions()).toEqual([]);
}

/** The open menu's options. A closed menu may stay in the document, hidden. */
function menuOptions(): HTMLElement[] {
    return [
        ...document.querySelectorAll<HTMLElement>('[role="option"]'),
    ].filter((option) => !option.closest('[hidden]'));
}

function framesOf(
    outputType: ScopeStats['outputType'],
    overrides: Partial<ScopeStats> = {},
): ScopeFrames {
    const stats = {
        activeMode: 'roll',
        max: 1,
        min: 0,
        msPerFrame: 10,
        outputType,
        ...overrides,
    } as ScopeStats;
    return new Map([
        [LANE_KEY, { data: new Float32Array(4), key: BUFFER_KEYS[0], stats }],
    ]);
}

describe('ScopeControls', () => {
    beforeEach(() => {
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
            null,
        );
        synth.updateScope.mockReset();
        synth.updateScope.mockImplementation(() => Promise.resolve());
        synth.autoScaleScope.mockReset();
        synth.autoScaleScope.mockImplementation(() => Promise.resolve({}));
    });

    afterEach(() => {
        vi.restoreAllMocks();
        document.body.replaceChildren();
    });

    test('a run whose code leaves out a range picked on the scope shows the code’s range', async () => {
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
        expect(await shownRange(second.chrome)).toBe('2V');

        views.setViews([scopeView()]);
        const state = views.getState(VIEW_KEY)!;
        expect(state.range).toEqual([-5, 5]);
        expect(state.rangeSettled).toBe(false);
        expect(state.timebaseOverride).toBeNull();
        expect(await shownRange(second.chrome)).toBe('5V');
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

    test('an unset range follows whether the lanes behind a view are gates', async () => {
        const views = new ScopeViewRegistry();
        const controls = new ScopeControls(views, {
            draw: () => {},
            redrawLast: () => {},
        });
        views.setViews([scopeView()]);
        const { chrome } = mountPane(views, controls);
        const state = views.getState(VIEW_KEY)!;

        drawScopeFrames(views, framesOf('gate'));
        expect(state.range).toEqual([0, 5]);

        views.setViews([scopeView()]);
        expect(views.getState(VIEW_KEY)).toBe(state);
        drawScopeFrames(views, framesOf('cv'));
        expect(state.range).toEqual([-5, 5]);
        expect(await shownRange(chrome)).toBe('5V');

        drawScopeFrames(views, framesOf('trig'));
        expect(state.range).toEqual([0, 5]);
    });

    test('a range picked on the scope stays when its lanes change kind', () => {
        const views = new ScopeViewRegistry();
        const controls = new ScopeControls(views, {
            draw: () => {},
            redrawLast: () => {},
        });
        views.setViews([scopeView()]);
        const { handlers } = mountPane(views, controls);
        const state = views.getState(VIEW_KEY)!;

        drawScopeFrames(views, framesOf('gate'));
        handlers.onSelectRange([-2, 2]);
        drawScopeFrames(views, framesOf('cv'));
        expect(state.range).toEqual([-2, 2]);
    });

    test('a control issued while a trigger drag request lands wins over the drag’s commit', async () => {
        const views = new ScopeViewRegistry();
        const controls = new ScopeControls(views, {
            draw: () => {},
            redrawLast: () => {},
        });
        views.setViews([scopeView({ triggerMode: 'trig' })]);
        const { handlers } = mountPane(views, controls);

        let landDrag = () => {};
        const sent: number[] = [];
        synth.updateScope.mockImplementationOnce(
            (_keys, update) =>
                new Promise<void>((resolve) => {
                    landDrag = () => {
                        sent.push(update.triggerThreshold!);
                        resolve();
                    };
                }),
        );
        synth.updateScope.mockImplementation((_keys, update) => {
            sent.push(update.triggerThreshold!);
            return Promise.resolve();
        });

        handlers.onDragTriggerThreshold(2);
        handlers.onCommitTriggerThreshold(3);
        handlers.onAutoScale();
        landDrag();
        await vi.waitFor(() => expect(synth.autoScaleScope).toHaveBeenCalled());
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(sent).toEqual([2]);
    });

    test('a trigger drag supersedes an Auto still in flight', async () => {
        const views = new ScopeViewRegistry();
        const controls = new ScopeControls(views, {
            draw: () => {},
            redrawLast: () => {},
        });
        views.setViews([scopeView({ triggerMode: 'trig' })]);
        const writes: ScopeConfigPatch[] = [];
        const { chrome, handlers } = mountPane(views, controls, (patch) =>
            writes.push(patch),
        );
        const dragging = vi.spyOn(chrome, 'isDraggingTrigger');
        const state = views.getState(VIEW_KEY)!;

        let landAuto = () => {};
        synth.autoScaleScope.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    landAuto = () => resolve({ ms: 20, triggerMode: 'roll' });
                }),
        );

        handlers.onAutoScale();
        dragging.mockReturnValue(true);
        handlers.onDragTriggerThreshold(2);
        landAuto();
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(state.triggerThresholdOverride).toBe(2);
        expect(writes).toEqual([]);

        dragging.mockReturnValue(false);
        handlers.onCommitTriggerThreshold(2.5);
        await vi.waitFor(() =>
            expect(synth.updateScope).toHaveBeenLastCalledWith(BUFFER_KEYS, {
                triggerThreshold: 2.5,
            }),
        );
        expect(writes).toEqual([{ trigger: 2.5 }]);
    });

    test('a zone keeps the height written back from it until a run brings the code’s', () => {
        const views = new ScopeViewRegistry();
        const controls = new ScopeControls(views, {
            draw: () => {},
            redrawLast: () => {},
        });
        views.setViews([scopeView({ height: 120 })]);
        const first: ScopeZoneHeight = { apply: vi.fn(), onCommit: null };
        mountPane(views, controls, undefined, first);
        expect(first.apply).not.toHaveBeenCalled();
        first.onCommit!(200);

        // Switching tabs away and back rebuilds the zone from the same run.
        views.removePane(VIEW_KEY);
        const second: ScopeZoneHeight = { apply: vi.fn(), onCommit: null };
        mountPane(views, controls, undefined, second);
        expect(second.apply).toHaveBeenCalledWith(200);

        views.setViews([scopeView({ height: 200 })]);
        expect(views.getState(VIEW_KEY)?.height).toBe(200);

        views.setViews([scopeView({ height: 150 })]);
        expect(views.getState(VIEW_KEY)?.height).toBeNull();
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

    test('the controls drive the scope and show what it answers', async () => {
        const views = new ScopeViewRegistry();
        const controls = new ScopeControls(views, {
            draw: () => {},
            redrawLast: () => {},
        });
        views.setViews([scopeView()]);
        const writes: ScopeConfigPatch[] = [];
        const { chrome } = mountPane(views, controls, (patch) =>
            writes.push(patch),
        );
        await Promise.resolve();
        const text = (selector: string) =>
            chrome.root.querySelector(selector)?.textContent;

        // Single-shot is only offered while triggered.
        expect(text('.scope-mode-label')).toBe('ROLL');
        expect(text('.scope-overlay-single')).toBeUndefined();
        await click(chrome.root, '.scope-mode-badge');
        expect(text('.scope-mode-label')).toBe('TRIG');
        expect(text('.scope-overlay-single')).toBe('Single');

        await click(chrome.root, '.scope-overlay-polarity');
        expect(text('.scope-overlay-polarity')).toBe('+');
        expect(writes).toEqual([{ trigger: true }, { range: [0, 5] }]);

        // The live readouts sit beside the React controls.
        expect(text('.scope-signal-line')).toBe('Freq unknown');

        chrome.dispose();
        await Promise.resolve();
        expect(text('.scope-mode-label')).toBeUndefined();
    });

    test('a timebase or range that is no preset is still shown', async () => {
        const chrome = new ScopeChrome({
            flex: false,
            heightPx: 128,
            initialRange: [-2, 5],
            initialTimebase: 35,
        });
        await Promise.resolve();
        const text = (selector: string) =>
            chrome.root.querySelector(selector)?.textContent;
        expect(text('.scope-overlay-timebase')).toBe('35 ms');
        expect(text('.scope-overlay-range')).toBe('-2..5V');
        chrome.dispose();
    });

    function mountScope(config: Partial<OscilloscopeView> = {}) {
        const views = new ScopeViewRegistry();
        const controls = new ScopeControls(views, {
            draw: () => {},
            redrawLast: () => {},
        });
        views.setViews([scopeView(config)]);
        const writes: ScopeConfigPatch[] = [];
        const pane = mountPane(views, controls, (patch) => writes.push(patch));
        document.body.append(pane.chrome.root);
        return { ...pane, controls, root: pane.chrome.root, views, writes };
    }

    test('a range picked from the menu keeps the scope’s polarity', async () => {
        const { chrome, root, writes } = mountScope();
        await pick(root, '.scope-overlay-range', '2V');
        await click(root, '.scope-overlay-polarity');
        await pick(root, '.scope-overlay-range', '10V');
        expect(writes).toEqual([
            { range: [-2, 2] },
            { range: [0, 2] },
            { range: [0, 10] },
        ]);
        chrome.dispose();
    });

    test('a custom scale stays in the menus after a preset is picked', async () => {
        const { chrome, handlers, root, writes } = mountScope();
        handlers.onSelectRange([-2, 5]);
        handlers.onSelectTimebase(35);
        writes.length = 0;

        await pick(root, '.scope-overlay-range', '10V');
        await pick(root, '.scope-overlay-timebase', '20 ms');
        await pick(root, '.scope-overlay-range', '-2..5V');
        await pick(root, '.scope-overlay-timebase', '35 ms');
        expect(writes).toEqual([
            { range: [-10, 10] },
            { timebase: 20 },
            { range: [-2, 5] },
            { timebase: 35 },
        ]);

        // A run whose code names a preset scale offers the presets alone.
        chrome.resetScale(500, [-5, 5]);
        expect(await openMenu(root, '.scope-overlay-timebase')).not.toContain(
            '35 ms',
        );
        chrome.dispose();
    });

    test('an unset timebase shows the engine’s until one is picked', async () => {
        const { chrome, handlers, root, views } = mountScope();
        const frame = framesOf('cv', { msPerFrame: 100 });
        expect(await shownText(root, '.scope-overlay-timebase')).toBe('500 ms');
        drawScopeFrames(views, frame);
        expect(await shownText(root, '.scope-overlay-timebase')).toBe('100 ms');

        handlers.onSelectTimebase(20);
        drawScopeFrames(views, frame);
        expect(await shownText(root, '.scope-overlay-timebase')).toBe('20 ms');
        chrome.dispose();
    });

    test('re-arming a held scope waits for the next trigger', async () => {
        const { chrome, root, views, writes } = mountScope();
        drawScopeFrames(views, framesOf('cv', { activeMode: 'single' }));
        expect(await shownText(root, '.scope-mode-label')).toBe('HELD');

        await click(root, '.scope-overlay-rearm');
        expect(synth.updateScope).toHaveBeenLastCalledWith(BUFFER_KEYS, {
            triggerMode: 'arm',
        });
        expect(await shownText(root, '.scope-mode-label')).toBe('WAIT');
        expect(writes).toEqual([]);
        chrome.dispose();
    });

    test('pressing a control keeps the focus and cursor in the code', async () => {
        const { chrome, root } = mountScope();
        await Promise.resolve();
        const editorPress = vi.fn();
        document.body.addEventListener('mousedown', editorPress);
        const press = new MouseEvent('mousedown', {
            bubbles: true,
            cancelable: true,
        });
        root.querySelector('.scope-mode-badge')!.dispatchEvent(press);
        document.body.removeEventListener('mousedown', editorPress);
        expect(press.defaultPrevented).toBe(true);
        expect(editorPress).not.toHaveBeenCalled();
        chrome.dispose();
    });

    test('a split scope’s bar shows and drives what its panes share', async () => {
        const { chrome, controls, root, views, writes } = mountScope();
        const bar = new ScopeGroupBar({
            initialRange: [-5, 5],
            triggerOptions: [
                { label: 'L', laneKey: LANE_KEY, spec: 'L' },
                { label: 'R', laneKey: 'lane:1', spec: 'R' },
            ],
        });
        document.body.append(bar.root);
        const state = views.getState(VIEW_KEY)!;
        state.groupBar = bar;
        controls.bind(VIEW_KEY, chrome, bar);
        views.syncViewChrome(VIEW_KEY, state);

        drawScopeFrames(views, framesOf('cv', { activeMode: 'single' }));
        expect(await shownText(bar.root, '.scope-overlay-single')).toBe(
            'Single',
        );
        expect(bar.root.querySelector('.scope-overlay-rearm')).not.toBeNull();

        await pick(bar.root, '.scope-overlay-range', '2V');
        expect(writes).toEqual([{ range: [-2, 2] }]);
        expect(await shownText(root, '.scope-overlay-range')).toBe('2V');

        views.setViews([
            scopeView({ range: [0, 10], rangeExplicit: true, timebase: 'bar' }),
        ]);
        expect(await shownText(bar.root, '.scope-overlay-range')).toBe('10V');
        expect(await shownText(bar.root, '.scope-overlay-timebase')).toBe(
            '1 bar',
        );

        bar.setChordName('Cmaj', true);
        expect(await shownText(bar.root, '.scope-group-bar-chord')).toBe(
            'Cmaj',
        );
        bar.dispose();
        chrome.dispose();
    });
});
