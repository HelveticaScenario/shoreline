// @vitest-environment jsdom

import { act, createElement } from 'react';
import type { editor } from 'monaco-editor';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { mount } from '../../../__tests__/mount';

const { setModuleParam } = vi.hoisted(() => ({ setModuleParam: vi.fn() }));
vi.mock('../../../electronAPI', () => ({
    default: { synthesizer: { setModuleParam } },
}));

import { realTextModel } from '../../__tests__/realTextModel';
import {
    checkLiteralDrag,
    DRAG_STEPS,
    parse,
} from '../../__tests__/dragChecks';
import { boundTextModel } from '../../../session/__tests__/boundTextModel';
import { NO_PATCH_UI, type RunningPatchUi } from '../../patchUi';
import { useControlActions, useControlViews } from '../useControls';
import { CODE_STYLE } from '../../../../lang/edits/__tests__/codeStyle';
import type { SessionControlApplyEvent } from '../../../../shared/sessionTypes';
import { setSessionSnapshot } from '../../../session/sessionBridge';
import { setSessionEditorBinding } from '../../../session/sessionEditorBinding';

const SOURCE = `$slider('cutoff', 0.5, 0, 1)
$slider('pitch', "440hz", "100hz", "2000hz")
$toggleBtn('on', false)
$cGroup('filter', { collapsed: false })
`;

/** The running patch's controls: `cutoff`, `on` and `hit`. */
const RUNNING = {
    ...NO_PATCH_UI,
    buttonDefs: [
        {
            group: [],
            label: 'on',
            mode: 'toggle',
            moduleId: 'on-1',
            value: false,
        },
        {
            group: [],
            label: 'hit',
            mode: 'gate',
            moduleId: 'hit-1',
            value: false,
        },
    ],
    sliderDefs: [
        {
            group: [],
            label: 'cutoff',
            max: 1,
            min: 0,
            moduleId: 'slider-1',
            unit: 'number',
            value: 0.5,
        },
    ],
    sourceId: 'a',
} as unknown as RunningPatchUi;

/** A panel over `source`, its views following every edit of the model. */
function panelOn(source: string, patchUi: RunningPatchUi = NO_PATCH_UI) {
    const document = boundTextModel(source);
    const { model } = document;
    const onUse = vi.fn();
    const inEditor: unknown[] = [];
    /** The values the panel's running controls are given. */
    const running: [string, number | boolean][] = [];
    const shown = {} as ReturnType<typeof useControlViews> &
        ReturnType<typeof useControlActions>;
    function Panel({ bufferId, code }: { bufferId: string; code: string }) {
        const controls = useControlViews(bufferId, code, patchUi);
        const actions = useControlActions({
            codeStyle: CODE_STYLE,
            controlAnchors: null,
            editorInstance: {
                focus: () => void inEditor.push('focus'),
                getModel: () => model,
                revealPositionInCenterIfOutsideViewport: () => {},
                setPosition: (position: unknown) =>
                    void inEditor.push(position),
                trigger: (_source: string, id: string) =>
                    void inEditor.push(id),
            } as Partial<editor.IStandaloneCodeEditor> as editor.IStandaloneCodeEditor,
            onUse,
            setButtonValue: (id, value) => void running.push([id, value]),
            setSliderValue: (id, value) => void running.push([id, value]),
            views: controls.views,
        });
        Object.assign(shown, controls, actions);
        return null;
    }
    const render = (bufferId: string, code: string) =>
        mount(createElement(Panel, { bufferId, code }));
    render('a', source);
    model.onDidChangeContent(() => render('a', model.getValue()));
    const slider = (label: string) =>
        shown.views.sliders.find((s) => s.label === label)!;
    const button = (label: string) =>
        shown.views.buttons.find((b) => b.label === label)!;
    return {
        ...document,
        button,
        inEditor,
        onUse,
        render,
        running,
        shown,
        slider,
    };
}

const rest = (ms: number) =>
    act(() => {
        vi.advanceTimersByTime(ms);
    });

beforeEach(() => {
    vi.useFakeTimers();
    setModuleParam.mockReset();
    parse.mockClear();
});

afterEach(() => {
    vi.useRealTimers();
});

describe('reading the controls', () => {
    test('waits until the code has rested for 50 ms', () => {
        const { shown, text, type } = panelOn(SOURCE);
        type(0, "$slider('new', 1, 0, 2)\n");
        rest(30);
        type(text().length, ' ');
        rest(49);
        expect(shown.views.sliders).toHaveLength(2);
        rest(1);
        expect(shown.views.sliders).toHaveLength(3);
    });

    test('keeps their places in the code as it is typed', () => {
        const { shown, type } = panelOn(SOURCE);
        parse.mockClear();
        type(0, '// a comment\n');
        expect(shown.views.sliders[0].callStart).toBe(13);
        expect(parse).not.toHaveBeenCalled();
    });

    test('is done at once when another buffer is shown', () => {
        const { render, shown } = panelOn(SOURCE);
        render('a', `$slider('new', 1, 0, 2)\n${SOURCE}`);
        render('b', '$btn("hit")');
        expect(shown.views.buttons).toHaveLength(1);
        expect(shown.bindBuffer('a').sliders).toHaveLength(3);
        expect(shown.bindBuffer('b').buttons).toHaveLength(1);
    });
});

describe('dragging a slider', () => {
    test('moves only its value, in the code, the engine and the panel', () => {
        const { onUse, running, shown, slider, ...document } = panelOn(
            SOURCE,
            RUNNING,
        );
        const valueAt = (i: number) => 0.51 + i / 100;
        const change = (i: number, phase: 'commit' | 'move') =>
            shown.changeSlider(slider('cutoff').callStart, valueAt(i), phase);
        checkLiteralDrag(
            document,
            (i) => {
                change(i, 'move');
                expect(slider('cutoff').value).toBe(valueAt(i));
                rest(16);
            },
            (i) => SOURCE.replace('0.5', `${valueAt(i)}`),
            () => change(DRAG_STEPS - 1, 'commit'),
        );
        expect(setModuleParam).toHaveBeenCalledTimes(DRAG_STEPS + 1);
        expect(running.at(-1)).toEqual(['slider-1', 0.55]);
        expect(onUse).toHaveBeenCalled();
    });

    test('of another slider, or a second time, is another undo step', () => {
        const { shown, slider, text, undo } = panelOn(SOURCE);
        const change = (label: string, value: number) =>
            shown.changeSlider(slider(label).callStart, value, 'move');
        change('cutoff', 0.6);
        change('pitch', 1);
        const pitched = text();
        change('cutoff', 0.7);
        undo();
        expect(text()).toBe(pitched);
        undo();
        expect(text()).toBe(SOURCE.replace('0.5', '0.6'));
        undo();
        expect(text()).toBe(SOURCE);
    });

    test('after a release is another undo step', () => {
        const { shown, slider, text, undo } = panelOn(SOURCE);
        for (const value of [0.6, 0.7]) {
            const { callStart } = slider('cutoff');
            shown.changeSlider(callStart, value, 'move');
            shown.changeSlider(callStart, value, 'commit');
        }
        undo();
        expect(text()).toBe(SOURCE.replace('0.5', '0.6'));
        undo();
        expect(text()).toBe(SOURCE);
    });
});

describe('a drag whose slider leaves the code', () => {
    const B = "$slider('b', 5, 0, 10)";
    const running = (label: string, value: number) => ({
        group: [],
        label,
        max: 10,
        min: 0,
        moduleId: `slider-${label}`,
        unit: 'number',
        value,
    });

    test('moves no other slider, in the code or the engine', () => {
        let callOfB = 0;
        const { model, shown, slider, text, type, undo } = panelOn(B, {
            ...NO_PATCH_UI,
            // Where each running slider's call is in the code.
            controlAnchors: {
                offsetOf: (moduleId: string) =>
                    moduleId === 'slider-b' ? callOfB : 0,
            },
            sliderDefs: [running('a', 1), running('b', 5)],
            sourceId: 'a',
        } as unknown as RunningPatchUi);
        model.pushStackElement();
        callOfB = 23;
        type(0, "$slider('a', 1, 0, 10)\n");
        model.pushStackElement();
        rest(50);
        for (const value of [2, 3]) {
            shown.changeSlider(slider('a').callStart, value, 'move');
            rest(16);
        }
        undo();
        callOfB = 0;
        undo();
        expect(text()).toBe(B);
        setModuleParam.mockClear();
        for (const value of [3.5, 4, 4.5, 4.8, 4.9]) {
            const dragged = slider('a');
            if (dragged) {
                shown.changeSlider(dragged.callStart, value, 'move');
            }
            rest(16);
        }
        expect(text()).toBe(B);
        expect(setModuleParam).not.toHaveBeenCalled();
        expect(shown.views.sliders.map(({ label }) => label)).toEqual(['b']);
    });

    test('goes on when other edits replace what is around it', () => {
        const source = `$slider('a', 1, 0, 10)\n${B}\n$sine('c4')\n`;
        const { model, render, shown, slider, text } = panelOn(source);
        shown.changeSlider(slider('b').callStart, 6, 'move');
        const edited = text()
            .replace("$slider('a'", "/* a */ $slider('a'")
            .replace('c4', 'c5');
        model.setValue(edited);
        render('a', edited);
        shown.changeSlider(slider('b').callStart, 7, 'move');
        expect(text()).toBe(edited.replace('6, 0', '7, 0'));
    });
});

test('a toggle click and a group click are one undo step each', () => {
    const { shown, text, undo } = panelOn(SOURCE);
    shown.changeButton(shown.views.buttons[0].callStart, true);
    const toggled = SOURCE.replace("'on', false", "'on', true");
    expect(text()).toBe(toggled);
    shown.toggleGroup(shown.groups[0], true);
    expect(text()).toBe(toggled.replace('collapsed: false', 'collapsed: true'));
    undo();
    expect(text()).toBe(toggled);
    undo();
    expect(text()).toBe(SOURCE);
});

test('undo and redo run in the editor, with its focus', () => {
    const { inEditor, shown } = panelOn(SOURCE);
    shown.runHistory('undo');
    shown.runHistory('redo');
    expect(inEditor).toEqual(['focus', 'undo', 'focus', 'redo']);
});

test('a toggle click gives the running toggle its new state', () => {
    const { button, running, shown } = panelOn(SOURCE, RUNNING);
    shown.changeButton(button('on').callStart, true);
    expect(running).toEqual([['on-1', true]]);
});

test('pressing and releasing a gate counts as one use', () => {
    const source = `${SOURCE}$btn('hit')\n`;
    const { button, onUse, running, shown } = panelOn(source, RUNNING);
    shown.changeButton(button('hit').callStart, true);
    shown.changeButton(button('hit').callStart, false);
    expect(onUse).toHaveBeenCalledOnce();
    expect(running).toEqual([
        ['hit-1', true],
        ['hit-1', false],
    ]);
});

test('jumping to a control puts the caret at its call, with the focus', () => {
    const { inEditor, shown, slider } = panelOn(SOURCE);
    shown.jumpTo(slider('pitch').callStart);
    expect(inEditor).toEqual([{ column: 1, lineNumber: 2 }, 'focus']);
});

test('reads and writes controls when bufferId is a non-path source id', () => {
    const patch = [
        `const drumG = $cGroup('drums', { collapsed: false })`,
        `kick: {`,
        `    const g = $cGroup('kick', { group: drumG })`,
        `    $tr808.kick($\`x\`, { decay: $slider('decay', 3, 0, 5, g) })`,
        `}`,
    ].join('\n');
    const { model, text } = realTextModel(
        patch,
        'file:///workspace/song.sl.mts',
    );
    const shown = {} as ReturnType<typeof useControlViews> &
        ReturnType<typeof useControlActions>;
    function ControlsPanel() {
        const controls = useControlViews('uuid-source-1', patch, NO_PATCH_UI);
        const actions = useControlActions({
            codeStyle: CODE_STYLE,
            controlAnchors: null,
            editorInstance: {
                getModel: () => model,
            } as Partial<editor.IStandaloneCodeEditor> as editor.IStandaloneCodeEditor,
            onUse: () => {},
            setButtonValue: () => {},
            setSliderValue: () => {},
            views: controls.views,
        });
        Object.assign(shown, controls, actions);
        return null;
    }
    mount(createElement(ControlsPanel));
    expect(shown.views.sliders).toHaveLength(1);
    expect(shown.views.sliders[0].group).toEqual(['drums', 'kick']);
    shown.changeSlider(shown.views.sliders[0].callStart, 1.5, 'commit');
    expect(text()).toContain(`$slider('decay', 1.5, 0, 5, g)`);
});

test('toggles and undoes automatic binding cGroup collapse via // @collapsed', () => {
    const patch = [
        `drums: $group()`,
        `kick$drums: $tr808.kick($\`x\`, { decay: $slider('decay', 3, 0, 5) })`,
    ].join('\n');
    const { model, text, undo } = realTextModel(
        patch,
        'file:///workspace/song.sl.mts',
    );
    const shown = {} as ReturnType<typeof useControlViews> &
        ReturnType<typeof useControlActions>;
    function ControlsPanel({ code }: { code: string }) {
        const controls = useControlViews('uuid-source-2', code, NO_PATCH_UI);
        const actions = useControlActions({
            codeStyle: CODE_STYLE,
            controlAnchors: null,
            editorInstance: {
                getModel: () => model,
            } as Partial<editor.IStandaloneCodeEditor> as editor.IStandaloneCodeEditor,
            onUse: () => {},
            setButtonValue: () => {},
            setSliderValue: () => {},
            views: controls.views,
        });
        Object.assign(shown, controls, actions);
        return null;
    }
    const render = (code: string) =>
        mount(createElement(ControlsPanel, { code }));
    render(patch);
    model.onDidChangeContent(() => render(model.getValue()));

    expect(shown.groups.map((g) => [g.group, g.label, g.collapsed])).toEqual([
        [[], 'drums', false],
        [['drums'], 'kick', false],
    ]);
    shown.toggleGroup(shown.groups[1], true);
    expect(text()).toBe(
        [
            `drums: $group()`,
            `// @collapsed`,
            `kick$drums: $tr808.kick($\`x\`, { decay: $slider('decay', 3, 0, 5) })`,
        ].join('\n'),
    );
    rest(60);
    expect(shown.groups.map((g) => [g.group, g.label, g.collapsed])).toEqual([
        [[], 'drums', false],
        [['drums'], 'kick', true],
    ]);
    shown.toggleGroup(shown.groups[1], false);
    expect(text()).toBe(patch);
    undo();
    expect(text()).toContain('// @collapsed\nkick$drums:');
    undo();
    expect(text()).toBe(patch);
});

test('streams throttled live slider moves, acquires/releases lock, and commits once on mouse-up', () => {
    const liveEvents: SessionControlApplyEvent[] = [];
    const lockEvents: Array<{
        bufferPath: string;
        controlId: string;
        locked: boolean;
    }> = [];
    const syncedPaths: string[] = [];

    const previousApi = window.electronAPI;
    window.electronAPI = {
        ...previousApi,
        session: {
            sendLiveControl: async (ev: SessionControlApplyEvent) => {
                liveEvents.push(ev);
            },
            setControlLock: async (
                bufferPath: string,
                controlId: string,
                locked: boolean,
            ) => {
                lockEvents.push({ bufferPath, controlId, locked });
            },
        },
    } as unknown as typeof window.electronAPI;
    setSessionEditorBinding({
        applyCodePreviewEdits: () => false,
        encodeRelPos: () => undefined,
        getModelText: () => null,
        rename: () => {},
        resolveRelPos: () => null,
        resyncModel: () => {},
        syncLocalPreviewToYjs: (bufferId) => {
            syncedPaths.push(bufferId);
            return true;
        },
    });
    act(() => {
        setSessionSnapshot({
            clockOffsetMs: 0,
            fileTree: [],
            hostName: 'Host',
            peers: [
                { color: '#5ec2f2', id: 'peer-1', name: 'Host', role: 'host' },
            ],
            role: 'host',
            roomCode: 'LIVE',
            selfId: 'peer-1',
            selfName: 'Host',
            status: 'connected',
            workspaceRoot: '/workspace',
        });
    });

    try {
        const src = `$slider('cutoff', 0.5, 0, 1)\n`;
        const { model } = realTextModel(src, 'file:///workspace/song.sl');
        const shown = {} as ReturnType<typeof useControlViews> &
            ReturnType<typeof useControlActions>;
        function SessionPanel() {
            const controls = useControlViews('a', src, RUNNING);
            const actions = useControlActions({
                codeStyle: CODE_STYLE,
                controlAnchors: null,
                editorInstance: {
                    getModel: () => model,
                } as Partial<editor.IStandaloneCodeEditor> as editor.IStandaloneCodeEditor,
                onUse: () => {},
                setButtonValue: () => {},
                setSliderValue: () => {},
                views: controls.views,
            });
            Object.assign(shown, controls, actions);
            return null;
        }
        mount(createElement(SessionPanel));
        const cutoff = shown.views.sliders[0];

        // First move acquires lock and immediately streams leading-edge live event
        shown.changeSlider(cutoff.callStart, 0.6, 'move');
        expect(lockEvents).toEqual([
            { bufferPath: 'song.sl', controlId: 'slider:cutoff', locked: true },
        ]);
        expect(liveEvents).toEqual([
            {
                bufferPath: 'song.sl',
                group: [],
                kind: 'slider',
                label: 'cutoff',
                live: true,
                value: 0.6,
            },
        ]);
        expect(syncedPaths).toEqual([]);

        // Rapid intermediary moves are throttled and still do not sync to Yjs
        shown.changeSlider(cutoff.callStart, 0.7, 'move');
        shown.changeSlider(cutoff.callStart, 0.8, 'move');
        expect(liveEvents).toHaveLength(1);
        expect(syncedPaths).toEqual([]);

        // Trailing edge fires after throttle interval
        rest(40);
        expect(liveEvents).toHaveLength(2);
        expect(liveEvents[1]).toMatchObject({
            kind: 'slider',
            live: true,
            value: 0.8,
        });

        // Commit syncs to Yjs ONCE, sends reliable final live:false event, and releases lock
        shown.changeSlider(cutoff.callStart, 0.85, 'commit');
        expect(syncedPaths).toEqual(['/workspace/song.sl']);
        expect(liveEvents[liveEvents.length - 1]).toEqual({
            bufferPath: 'song.sl',
            group: [],
            kind: 'slider',
            label: 'cutoff',
            live: false,
            value: 0.85,
        });
        expect(lockEvents[lockEvents.length - 1]).toEqual({
            bufferPath: 'song.sl',
            controlId: 'slider:cutoff',
            locked: false,
        });
    } finally {
        window.electronAPI = previousApi;
        setSessionEditorBinding(null);
        act(() => {
            setSessionSnapshot({
                clockOffsetMs: 0,
                fileTree: [],
                hostName: null,
                peers: [],
                role: null,
                roomCode: null,
                selfId: null,
                selfName: '',
                status: 'disconnected',
                workspaceRoot: null,
            });
        });
    }
});

test('a patch that lands under a slider held still takes its value', () => {
    const liveEvents: SessionControlApplyEvent[] = [];
    const lockEvents: Array<{
        bufferPath: string;
        controlId: string;
        locked: boolean;
    }> = [];
    const syncedPaths: string[] = [];

    const previousApi = window.electronAPI;
    window.electronAPI = {
        ...previousApi,
        session: {
            sendLiveControl: async (ev: SessionControlApplyEvent) => {
                liveEvents.push(ev);
            },
            setControlLock: async (
                bufferPath: string,
                controlId: string,
                locked: boolean,
            ) => {
                lockEvents.push({ bufferPath, controlId, locked });
            },
        },
    } as unknown as typeof window.electronAPI;
    setSessionEditorBinding({
        applyCodePreviewEdits: () => false,
        encodeRelPos: () => undefined,
        getModelText: () => null,
        rename: () => {},
        resolveRelPos: () => null,
        resyncModel: () => {},
        syncLocalPreviewToYjs: (bufferId) => {
            syncedPaths.push(bufferId);
            return true;
        },
    });
    act(() => {
        setSessionSnapshot({
            clockOffsetMs: 0,
            fileTree: [],
            hostName: 'Host',
            peers: [
                { color: '#5ec2f2', id: 'peer-1', name: 'Host', role: 'host' },
            ],
            role: 'host',
            roomCode: 'LIVE',
            selfId: 'peer-1',
            selfName: 'Host',
            status: 'connected',
            workspaceRoot: '/workspace',
        });
    });

    try {
        const src = `$slider('cutoff', 0.5, 0, 1)\n`;
        const { model } = realTextModel(src, 'file:///workspace/song.sl');
        const shown = {} as ReturnType<typeof useControlViews> &
            ReturnType<typeof useControlActions>;
        function SessionPanel({ anchors }: { anchors: object }) {
            const controls = useControlViews('a', src, RUNNING);
            const actions = useControlActions({
                codeStyle: CODE_STYLE,
                controlAnchors: anchors as never,
                editorInstance: {
                    getModel: () => model,
                } as Partial<editor.IStandaloneCodeEditor> as editor.IStandaloneCodeEditor,
                onUse: () => {},
                setButtonValue: () => {},
                setSliderValue: () => {},
                views: controls.views,
            });
            Object.assign(shown, controls, actions);
            return null;
        }
        const anchors = {};
        const panel = () => createElement(SessionPanel, { anchors });
        mount(panel());
        const cutoff = shown.views.sliders[0];
        shown.changeSlider(cutoff.callStart, 0.6, 'move');
        rest(100);
        setModuleParam.mockClear();
        mount(panel());
        expect(setModuleParam).not.toHaveBeenCalled();
        expect(liveEvents).toHaveLength(1);

        mount(createElement(SessionPanel, { anchors: {} }));
        rest(100);
        expect(setModuleParam).toHaveBeenCalledOnce();
        expect(liveEvents).toHaveLength(2);
        expect(liveEvents[1]).toMatchObject({ live: true, value: 0.6 });

        shown.changeSlider(cutoff.callStart, 0.6, 'commit');
        setModuleParam.mockClear();
        mount(createElement(SessionPanel, { anchors: {} }));
        rest(100);
        expect(setModuleParam).not.toHaveBeenCalled();
    } finally {
        window.electronAPI = previousApi;
        setSessionEditorBinding(null);
        act(() => {
            setSessionSnapshot({
                clockOffsetMs: 0,
                fileTree: [],
                hostName: null,
                peers: [],
                role: null,
                roomCode: null,
                selfId: null,
                selfName: '',
                status: 'disconnected',
                workspaceRoot: null,
            });
        });
    }
});
