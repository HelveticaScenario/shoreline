// @vitest-environment jsdom

import { act, createElement } from 'react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { mount } from '../../../__tests__/mount';
import { realTextModel } from '../../__tests__/textModel';

const { electronAPI, editorNow } = vi.hoisted(() => ({
    editorNow: { current: null as unknown },
    electronAPI: {
        executeDSL: vi.fn(),
        languageServer: { patchClosed: vi.fn() },
        synthesizer: { getModuleParams: vi.fn(), stop: vi.fn() },
    },
}));
vi.mock('../../../electronAPI', () => ({ default: electronAPI }));
vi.mock('../../../keybindings/dispatch', () => ({
    getActiveEditor: () => editorNow.current,
}));

import type { DSLExecuteResult } from '../../../../shared/ipcTypes';
import type { EqPanelController } from '../../../eq/eqPanelController';
import type { KeyframesPanelController } from '../../../keyframes/keyframesPanelController';
import type { MixerController } from '../../../mixer/MixerController';
import { usePatchRunner } from '../usePatchRunner';

const PATCH = 'file:///song.sl';
const SLIDER = {
    label: 'cutoff',
    max: 5,
    min: 0,
    moduleId: 'slider-1',
    value: 2,
};
/** A run that played, showing one slider. */
const PLAYED = {
    sliders: [SLIDER],
    success: true,
    updateId: 7,
} as unknown as DSLExecuteResult;
const QUEUED = 7;

const errors = {
    clear: vi.fn(),
    error: null,
    fail: vi.fn(),
    show: vi.fn(),
    showFailure: vi.fn(),
    validationErrors: null,
};
const panel = { commit: vi.fn(), stage: () => [] };

/** A mounted runner, whose fields follow each render. */
function mountRunner() {
    const runner = {} as ReturnType<typeof usePatchRunner>;
    function Runner() {
        Object.assign(
            runner,
            usePatchRunner({
                activeBufferId: 'song.sl',
                activeSourceId: 'song',
                buffers: [],
                eqController: panel as unknown as EqPanelController,
                errors,
                getCode: () => 'kick: $saw(1)',
                keyframesController:
                    panel as unknown as KeyframesPanelController,
                mixer: panel as unknown as MixerController,
            }),
        );
        return null;
    }
    mount(createElement(Runner));
    return runner;
}

/** A patch open in an editor, and its runner, before anything has run. */
const opened = () => {
    const song = realTextModel('kick: $saw(1)', PATCH);
    editorNow.current = { getModel: () => song.model };
    return { runner: mountRunner(), song };
};

/** The transport after the audio thread applied or cancelled updates. */
const transport = (applied: number, cancelled = 0) =>
    ({
        lastAppliedUpdateId: applied,
        lastCancelledUpdateId: cancelled,
    }) as never;

beforeEach(() => {
    vi.clearAllMocks();
    electronAPI.synthesizer.getModuleParams.mockResolvedValue({});
    editorNow.current = null;
});

describe('a run', () => {
    test('sends the text with the uri and version of its model', async () => {
        const { runner, song } = opened();
        song.type(0, ' ');
        electronAPI.executeDSL.mockResolvedValue({
            cancelled: true,
            success: false,
        });
        await act(() => runner.submit());
        expect(electronAPI.executeDSL).toHaveBeenCalledWith({
            source: 'kick: $saw(1)',
            sourceId: 'song',
            trigger: undefined,
            uri: PATCH,
            version: 2,
        });
    });

    test('tells Main once when its model closes, however often it ran', async () => {
        const { runner, song } = opened();
        electronAPI.executeDSL.mockResolvedValue({
            cancelled: true,
            success: false,
        });
        await act(() => runner.submit());
        await act(() => runner.submit());
        expect(electronAPI.languageServer.patchClosed).not.toHaveBeenCalled();
        song.model.dispose();
        expect(electronAPI.languageServer.patchClosed.mock.calls).toEqual([
            [PATCH],
        ]);
    });

    test('that is cancelled leaves the panel and its errors as they are', async () => {
        const runner = mountRunner();
        const { patchUi, runningBufferId } = runner;
        electronAPI.executeDSL.mockResolvedValue({
            cancelled: true,
            success: false,
        });
        await act(() => runner.submit());
        expect(runner.patchUi).toBe(patchUi);
        expect(runner.runningBufferId).toBe(runningBufferId);
        expect(runner.getLastResult()).toBeNull();
        expect(errors.clear).not.toHaveBeenCalled();
        expect(errors.fail).not.toHaveBeenCalled();
        expect(errors.showFailure).not.toHaveBeenCalled();
    });

    test('that fails shows its failure and runs nothing', async () => {
        const runner = mountRunner();
        const failed = { errorMessage: 'no such module', success: false };
        electronAPI.executeDSL.mockResolvedValue(failed);
        await act(() => runner.submit());
        expect(errors.showFailure).toHaveBeenCalledWith(failed);
        expect(runner.runningBufferId).toBeNull();
        expect(runner.patchUi.sliderDefs).toEqual([]);
    });

    test('that throws shows its message', async () => {
        const runner = mountRunner();
        electronAPI.executeDSL.mockRejectedValue(new Error('Main went away'));
        await act(() => runner.submit());
        expect(errors.fail).toHaveBeenCalledWith('Main went away');
    });

    test('that plays shows its controls at once', async () => {
        const runner = mountRunner();
        electronAPI.executeDSL.mockResolvedValue(PLAYED);
        await act(() => runner.submit());
        expect(runner.runningBufferId).toBe('song.sl');
        expect(runner.patchUi.sliderDefs).toEqual([SLIDER]);
        expect(errors.clear).toHaveBeenCalledOnce();
    });
});

describe('a run queued for the next bar', () => {
    test('shows its controls only once the audio thread applies it', async () => {
        const runner = mountRunner();
        electronAPI.executeDSL.mockResolvedValue(PLAYED);
        await act(() => runner.submit('NextBar'));
        expect(runner.runningBufferId).toBe('song.sl');
        act(() => runner.settleQueuedUpdate(transport(QUEUED - 1)));
        expect(runner.patchUi.sliderDefs).toEqual([]);
        act(() => runner.settleQueuedUpdate(transport(QUEUED)));
        expect(runner.patchUi.sliderDefs).toEqual([SLIDER]);
    });

    test('that is cancelled gives the running marker back', async () => {
        const runner = mountRunner();
        electronAPI.executeDSL.mockResolvedValue(PLAYED);
        await act(() => runner.submit('NextBar'));
        act(() => runner.settleQueuedUpdate(transport(0, QUEUED)));
        expect(runner.runningBufferId).toBeNull();
        expect(runner.patchUi.sliderDefs).toEqual([]);
        act(() => runner.settleQueuedUpdate(transport(QUEUED)));
        expect(runner.patchUi.sliderDefs).toEqual([]);
    });
});

test('Stop stops the engine and clears the running marker', async () => {
    const runner = mountRunner();
    electronAPI.executeDSL.mockResolvedValue(PLAYED);
    await act(() => runner.submit());
    await act(() => runner.stop());
    expect(electronAPI.synthesizer.stop).toHaveBeenCalledOnce();
    expect(runner.runningBufferId).toBeNull();
    expect(runner.isClockRunning).toBe(false);
    expect(runner.patchUi.sourceId).toBeNull();
});

test('syncs slider values from the engine on commit without overwriting newer moves', async () => {
    let answer!: (params: Record<string, object>) => void;
    electronAPI.synthesizer.getModuleParams.mockImplementation(
        () =>
            new Promise((resolve) => {
                answer = resolve;
            }),
    );
    const runner = mountRunner();
    electronAPI.executeDSL.mockResolvedValue(PLAYED);
    await act(() => runner.submit());
    expect(runner.patchUi.sliderDefs[0].value).toBe(2);
    await act(async () => {
        answer({ 'slider-1': { value: 4.5 } });
    });
    expect(runner.patchUi.sliderDefs[0].value).toBe(4.5);

    // A move made while the engine read is in flight wins over the older read.
    await act(() => runner.submit());
    act(() => runner.setSliderValue('slider-1', 1.25));
    await act(async () => {
        answer({ 'slider-1': { value: 4.5 } });
    });
    expect(runner.patchUi.sliderDefs[0].value).toBe(1.25);
});
