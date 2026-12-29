import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { PianorollDef } from '../../shared/dsl/pianorollTypes';
import type { TransportSnapshot } from '../../shared/ipcTypes';
import { tokens } from '../design';
import type { ScopeView } from '../types/editor';
import { createPianorollChrome } from './pianoroll/pianorollChrome';
import { ScopeCanvases } from './scopeCanvases';

vi.mock('../electronAPI', () => ({ default: {} }));

function makeElement(tag = 'div') {
    const props: Record<string, string> = {};
    const style = Object.assign(props, {
        setProperty(k: string, v: string) {
            props[k] = v;
        },
    });
    const el: Record<string, unknown> = {
        appendChild(child: Record<string, unknown>) {
            (el.children as unknown[]).push(child);
            if (!el.firstElementChild) {
                el.firstElementChild = child;
            }
            return child;
        },
        children: [] as unknown[],
        className: '',
        dataset: {} as Record<string, string>,
        firstElementChild: null,
        getContext: () => ({
            clearRect: () => {},
            fillRect: () => {},
            setLineDash: () => {},
            strokeRect: () => {},
            fillStyle: '',
            globalAlpha: 1,
            lineWidth: 1,
            strokeStyle: '',
        }),
        height: 162,
        hidden: false,
        remove: () => {},
        replaceChildren: () => {
            el.children = [];
            el.firstElementChild = null;
        },
        scrollWidth: 20,
        style,
        tagName: tag.toUpperCase(),
        textContent: '',
        title: '',
        toggleAttribute: () => {},
        width: 400,
    };
    return el;
}

const TRANSPORT: TransportSnapshot = {
    bar: 1,
    barPhase: 0.5,
    beatInBar: 2,
    bpm: 120,
    hasQueuedUpdate: false,
    isPlaying: true,
    lastAppliedUpdateId: 1,
    lastCancelledUpdateId: 0,
    linkEnabled: false,
    linkPeers: 0,
    linkPendingStart: false,
    linkPhase: 0,
    sessionBar: 0,
    sessionClockActive: false,
    sessionPendingStart: false,
    timeSigDenominator: 4,
    timeSigNumerator: 4,
};

function signalRoll(key: string): ScopeView {
    const pianoroll: PianorollDef = {
        color: 'single',
        history: 4,
        kind: 'signal',
        lanes: 1,
        moduleId: '_pianoroll-1',
        pattern: null,
        range: null,
        trace: false,
    };
    return { decorationIndex: 0, file: 'buf', key, pianoroll };
}

function patternRoll(key: string): ScopeView {
    const pianoroll: PianorollDef = {
        color: 'single',
        history: 2,
        kind: 'pattern',
        lanes: 1,
        moduleId: '$cycle-1',
        pattern: {
            chords: [{ end: 1, name: 'c4', start: 0 }],
            groove: null,
            notes: [{ end: 1, semitone: 0, start: 0 }],
            period: 2,
            ribbonLength: 2,
            ribbonOffset: 0,
        },
        range: null,
        trace: false,
    };
    return { decorationIndex: 0, file: 'buf', key, pianoroll };
}

describe('ScopeCanvases', () => {
    beforeEach(() => {
        vi.stubGlobal('window', { devicePixelRatio: 1 });
        vi.stubGlobal('document', {
            createElement: (tag: string) => makeElement(tag),
        });
        vi.stubGlobal(
            'ResizeObserver',
            class {
                observe() {}
                disconnect() {}
            },
        );
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    test('hasShownRecordedPianoroll tracks only signal or traced rolls on screen', () => {
        const canvases = new ScopeCanvases();
        const sigView = signalRoll('pianoroll:0:_pianoroll-1');
        const patView = patternRoll('pianoroll:0:$cycle-1');

        canvases.setViews([patView]);
        const patChrome = createPianorollChrome(1);
        canvases.register(patView.key, {
            canvas: patChrome.canvas,
            kind: 'pianoroll',
        });
        expect(canvases.hasShownRecordedPianoroll()).toBe(false);

        canvases.setViews([sigView]);
        expect(canvases.hasShownRecordedPianoroll()).toBe(false);
        const sigChrome = createPianorollChrome(1);
        canvases.register(sigView.key, {
            canvas: sigChrome.canvas,
            kind: 'pianoroll',
        });
        expect(canvases.hasShownRecordedPianoroll()).toBe(true);

        canvases.unregister(sigView.key);
        expect(canvases.hasShownRecordedPianoroll()).toBe(false);

        canvases.setWatched(true);
        expect(canvases.hasShownRecordedPianoroll()).toBe(true);
    });

    test('a watched roll has frames without a canvas', () => {
        const canvases = new ScopeCanvases();
        const view = patternRoll('pianoroll:0:$cycle-1');
        canvases.setViews([view]);
        canvases.drawPianorolls(TRANSPORT, null);
        expect(canvases.lastRoll(view.key)).toBeUndefined();

        canvases.setWatched(true);
        canvases.drawPianorolls(TRANSPORT, null);
        expect(canvases.lastRoll(view.key)?.frame.notes).not.toHaveLength(0);
    });

    test('remounting a roll while stopped redraws its saved frame', async () => {
        const canvases = new ScopeCanvases();
        const view = patternRoll('pianoroll:0:$cycle-1');
        canvases.setViews([view]);

        const firstChrome = createPianorollChrome(1);
        canvases.register(view.key, {
            canvas: firstChrome.canvas,
            kind: 'pianoroll',
        });
        canvases.drawPianorolls(TRANSPORT, null);

        // Simulate switching away (unmount) while stopped.
        canvases.unregister(view.key);

        // Simulate returning to the tab (new canvas mounted while stopped).
        const secondChrome = createPianorollChrome(1);
        const fills: string[] = [];
        const ctx = {
            clearRect: () => {},
            fillRect: () => {
                fills.push(ctx.fillStyle);
            },
            setLineDash: () => {},
            strokeRect: () => {},
            fillStyle: '',
            globalAlpha: 1,
            lineWidth: 1,
            strokeStyle: '',
        };
        secondChrome.canvas.getContext = (() => ctx) as never;
        canvases.register(view.key, {
            canvas: secondChrome.canvas,
            kind: 'pianoroll',
        });
        expect(fills).toEqual([]);

        await Promise.resolve();
        expect(fills).toContain(tokens.color.accent.primary);
    });

    test('setViews evicts stale frames before a remounted roll replays them', async () => {
        const canvases = new ScopeCanvases();
        const key = 'pianoroll:0:$cycle-1';
        const firstView = patternRoll(key);
        canvases.setViews([firstView]);

        const firstChrome = createPianorollChrome(1);
        canvases.register(key, {
            canvas: firstChrome.canvas,
            kind: 'pianoroll',
        });
        canvases.drawPianorolls(TRANSPORT, null);

        // Child view-zone effect unregisters the old canvas and mounts the new
        // one before parent setViews commits the new patch's PianorollDef.
        canvases.unregister(key);
        expect(firstChrome.onResize).toBeNull();

        const secondChrome = createPianorollChrome(1);
        const fills: string[] = [];
        const ctx = {
            clearRect: () => {},
            fillRect: () => {
                fills.push(ctx.fillStyle);
            },
            setLineDash: () => {},
            strokeRect: () => {},
            fillStyle: '',
            globalAlpha: 1,
            lineWidth: 1,
            strokeStyle: '',
        };
        secondChrome.canvas.getContext = (() => ctx) as never;
        canvases.register(key, {
            canvas: secondChrome.canvas,
            kind: 'pianoroll',
        });

        const secondView = patternRoll(key);
        canvases.setViews([secondView]);
        await Promise.resolve();
        expect(fills).toEqual([]);

        // Overwriting a key with another canvas detaches the replaced chrome.
        const thirdChrome = createPianorollChrome(1);
        canvases.register(key, {
            canvas: thirdChrome.canvas,
            kind: 'pianoroll',
        });
        expect(secondChrome.onResize).toBeNull();
        expect(thirdChrome.onResize).not.toBeNull();
    });

    test('a resized roll redraws its last frame synchronously', () => {
        const canvases = new ScopeCanvases();
        const view = patternRoll('pianoroll:0:$cycle-1');
        canvases.setViews([view]);

        const chrome = createPianorollChrome(1);
        let fillCount = 0;
        const ctx = {
            clearRect: () => {},
            fillRect: () => {
                fillCount++;
            },
            setLineDash: () => {},
            strokeRect: () => {},
            fillStyle: '',
            globalAlpha: 1,
            lineWidth: 1,
            strokeStyle: '',
        };
        chrome.canvas.getContext = (() => ctx) as never;
        canvases.register(view.key, {
            canvas: chrome.canvas,
            kind: 'pianoroll',
        });
        canvases.drawPianorolls(TRANSPORT, null);

        fillCount = 0;
        chrome.onResize?.();
        expect(fillCount).toBeGreaterThan(0);
    });
});
