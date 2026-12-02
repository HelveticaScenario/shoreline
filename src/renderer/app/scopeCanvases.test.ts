import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { PianorollDef } from '../../shared/dsl/pianorollTypes';
import type { TransportSnapshot } from '../../shared/ipcTypes';
import type { ScopeView } from '../types/editor';
import { createPianorollChrome } from './pianoroll/pianorollChrome';
import { ScopeCanvases } from './scopeCanvases';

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
    let accent = '#111111';
    let rafQueue: (() => void)[] = [];

    beforeEach(() => {
        accent = '#111111';
        rafQueue = [];
        vi.stubGlobal('window', { devicePixelRatio: 1 });
        vi.stubGlobal('document', {
            createElement: (tag: string) => makeElement(tag),
            documentElement: {},
        });
        vi.stubGlobal('getComputedStyle', () => ({
            getPropertyValue: (name: string) =>
                name === '--accent-primary' ? accent : '',
        }));
        vi.stubGlobal('requestAnimationFrame', (cb: () => void) => {
            rafQueue.push(cb);
            return rafQueue.length;
        });
        vi.stubGlobal('cancelAnimationFrame', () => {});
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

    test('hasMountedRecordedPianoroll tracks only mounted signal or traced rolls', () => {
        const canvases = new ScopeCanvases();
        const sigView = signalRoll('pianoroll:0:_pianoroll-1');
        const patView = patternRoll('pianoroll:0:$cycle-1');

        canvases.setViews([patView]);
        const patChrome = createPianorollChrome(1);
        canvases.register(patView.key, patChrome.canvas);
        expect(canvases.hasMountedRecordedPianoroll()).toBe(false);

        canvases.setViews([sigView]);
        expect(canvases.hasMountedRecordedPianoroll()).toBe(false);
        const sigChrome = createPianorollChrome(1);
        canvases.register(sigView.key, sigChrome.canvas);
        expect(canvases.hasMountedRecordedPianoroll()).toBe(true);

        canvases.unregister(sigView.key);
        expect(canvases.hasMountedRecordedPianoroll()).toBe(false);
    });

    test('remounting a roll while stopped redraws its saved frame with fresh theme colors', () => {
        const canvases = new ScopeCanvases();
        const view = patternRoll('pianoroll:0:$cycle-1');
        canvases.setViews([view]);

        const firstChrome = createPianorollChrome(1);
        canvases.register(view.key, firstChrome.canvas);
        canvases.drawPianorolls(TRANSPORT, null);

        // Simulate switching away (unmount) and changing theme while stopped.
        canvases.unregister(view.key);
        accent = '#ff00ff';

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
        canvases.register(view.key, secondChrome.canvas);

        expect(rafQueue).toHaveLength(1);
        rafQueue.shift()!();
        expect(fills).toContain('#ff00ff');

        // Another theme switch while stopped redraws immediately via redrawPianorolls.
        fills.length = 0;
        accent = '#00ffaa';
        canvases.redrawPianorolls();
        expect(fills).toContain('#00ffaa');
    });
});
