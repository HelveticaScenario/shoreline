// @vitest-environment jsdom

import { act, createElement } from 'react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { mount } from '../../../__tests__/mount';
import { realTextModel } from '../../__tests__/textModel';

const { electronAPI, editorNow, inSession } = vi.hoisted(() => ({
    editorNow: { current: null as unknown },
    electronAPI: {
        executeDSL: vi.fn(),
        languageServer: { patchClosed: vi.fn() },
        session: { playbackRun: vi.fn() },
        synthesizer: {
            getModuleParams: vi.fn(),
            stop: vi.fn(),
            updateOutcomes: vi.fn(),
        },
    },
    inSession: { current: false },
}));
vi.mock('../../../electronAPI', () => ({ default: electronAPI }));
vi.mock('../../../session/sessionBridge', async (importActual) => ({
    ...(await importActual<object>()),
    isInMultiplayerSession: () => inSession.current,
    toSessionBufferPath: (bufferId: string) => bufferId,
}));
// The mixer writes no code here, so the editor stays out.
vi.mock('../../editGesture', () => ({ gestureOn: () => null }));
vi.mock('../../../keybindings/dispatch', () => ({
    getActiveEditor: () => editorNow.current,
}));

import type { UpdateStatus } from '@modular/core';
import type { DSLExecuteResult } from '../../../../shared/ipcTypes';
import type { VuMeterDef } from '../../../../shared/dsl/vuMeterTypes';
import type { EqPanelController } from '../../../eq/eqPanelController';
import type { KeyframesPanelController } from '../../../keyframes/keyframesPanelController';
import { MixerController } from '../../../mixer/MixerController';
import type { EditorBuffer } from '../../../types/editor';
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
const panel = { commit: vi.fn(), flushCode: vi.fn(), stage: () => [] };

/** The mixer of the runner `mountRunner` last mounted. */
let mixer: MixerController;

/** A mounted runner over `buffers`, whose fields follow each render. */
function mountRunner(buffers: EditorBuffer[] = []) {
    const runner = {} as ReturnType<typeof usePatchRunner>;
    mixer = new MixerController({
        setMixerMuteSolo: () => Promise.resolve({}),
        setModuleParam: () => Promise.resolve(),
    });
    function Runner() {
        Object.assign(
            runner,
            usePatchRunner({
                activeBufferId: 'song.sl',
                activeSourceId: 'song',
                buffers,
                eqController: panel as unknown as EqPanelController,
                errors,
                getCode: () => 'kick: $saw(1)',
                keyframesController:
                    panel as unknown as KeyframesPanelController,
                mixer,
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

/** Bumped by each poll, so every poll asks the engine again. */
let polls = 0;

/**
 * One transport poll, the engine answering that each run in `statuses`
 * stands as given, with `firedSlots` fired for a slot run.
 */
async function poll(
    runner: ReturnType<typeof usePatchRunner>,
    statuses: Record<number, UpdateStatus>,
    firedSlots: string[] = [],
) {
    electronAPI.synthesizer.updateOutcomes.mockImplementation((ids: number[]) =>
        Promise.resolve(
            ids.map((updateId) => ({
                firedSlots,
                status: statuses[updateId] ?? 'pending',
                updateId,
            })),
        ),
    );
    polls += 1;
    await act(async () => {
        runner.settleQueuedUpdate({
            lastAppliedUpdateId: polls,
            lastCancelledUpdateId: 0,
            lastLandedUpdateId: polls,
        } as never);
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
}

beforeEach(() => {
    vi.clearAllMocks();
    electronAPI.synthesizer.getModuleParams.mockResolvedValue({});
    editorNow.current = null;
    inSession.current = false;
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

    test('names the patch file it runs, for its history', async () => {
        const song = realTextModel('kick: $saw(1)', PATCH);
        editorNow.current = { getModel: () => song.model };
        const runner = mountRunner([
            {
                content: 'kick: $saw(1)',
                dirty: false,
                filePath: 'song.sl',
                id: 'song',
                kind: 'file',
                savedContent: 'kick: $saw(1)',
            },
        ]);
        electronAPI.executeDSL.mockResolvedValue({
            cancelled: true,
            success: false,
        });
        await act(() => runner.submit());
        expect(electronAPI.executeDSL).toHaveBeenCalledWith(
            expect.objectContaining({ filePath: 'song.sl', sourceId: 'song' }),
        );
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

describe('a run in a session', () => {
    test('goes to the Host instead of the local engine', async () => {
        inSession.current = true;
        const runner = mountRunner();
        electronAPI.session.playbackRun.mockResolvedValue({ kind: 'run' });
        await act(() => runner.submit('NextBar'));
        expect(electronAPI.session.playbackRun).toHaveBeenCalledWith(
            'song.sl',
            'NextBar',
        );
        expect(electronAPI.executeDSL).not.toHaveBeenCalled();
    });

    test('that is cancelled shows no error', async () => {
        inSession.current = true;
        const runner = mountRunner();
        electronAPI.session.playbackRun.mockResolvedValue({
            kind: 'cancelled',
        });
        await act(() => runner.submit());
        expect(errors.fail).not.toHaveBeenCalled();
    });

    test('that fails shows its message', async () => {
        inSession.current = true;
        const runner = mountRunner();
        electronAPI.session.playbackRun.mockRejectedValue(
            new Error('Asset sync failed for Guest: disk full'),
        );
        await act(() => runner.submit());
        expect(errors.fail).toHaveBeenCalledWith(
            'Asset sync failed for Guest: disk full',
        );
    });
});

describe('a run queued for the next bar', () => {
    test('shows its controls only once the audio thread applies it', async () => {
        const runner = mountRunner();
        electronAPI.executeDSL.mockResolvedValue(PLAYED);
        await act(() => runner.submit('NextBar'));
        expect(runner.runningBufferId).toBe('song.sl');
        await poll(runner, { [QUEUED]: 'pending' });
        expect(runner.patchUi.sliderDefs).toEqual([]);
        await poll(runner, { [QUEUED]: 'applied' });
        expect(runner.patchUi.sliderDefs).toEqual([SLIDER]);
    });

    test('waits for apply when the engine queues an immediate run (e.g. Link buffer switch)', async () => {
        const runner = mountRunner();
        electronAPI.executeDSL.mockResolvedValue({ ...PLAYED, queued: true });
        await act(() => runner.submit());
        expect(runner.patchUi.sliderDefs).toEqual([]);
        expect(electronAPI.synthesizer.getModuleParams).not.toHaveBeenCalled();
        await poll(runner, { [QUEUED]: 'applied' });
        expect(runner.patchUi.sliderDefs).toEqual([SLIDER]);
        expect(electronAPI.synthesizer.getModuleParams).toHaveBeenCalledOnce();
    });

    test('shows its errors only once the audio thread applies it', async () => {
        const runner = mountRunner();
        electronAPI.executeDSL.mockResolvedValue({
            ...PLAYED,
            partial: true,
            slotErrors: [{ message: 'bad gain', slotId: 'track:lead' }],
        });
        await act(() => runner.submit('NextBar'));
        expect(errors.fail).not.toHaveBeenCalled();
        expect(errors.clear).not.toHaveBeenCalled();
        await poll(runner, { [QUEUED]: 'applied' });
        expect(errors.fail).toHaveBeenCalledWith(
            expect.stringContaining('track:lead: bad gain'),
        );
    });

    test("that is cancelled keeps the playing patch's errors", async () => {
        const runner = mountRunner();
        electronAPI.executeDSL.mockResolvedValue(PLAYED);
        await act(() => runner.submit('NextBar'));
        await poll(runner, { [QUEUED]: 'cancelled' });
        expect(errors.clear).not.toHaveBeenCalled();
        expect(errors.fail).not.toHaveBeenCalled();
    });

    test('that is cancelled gives the running marker back', async () => {
        const runner = mountRunner();
        electronAPI.executeDSL.mockResolvedValue(PLAYED);
        await act(() => runner.submit('NextBar'));
        await poll(runner, { [QUEUED]: 'cancelled' });
        expect(runner.runningBufferId).toBeNull();
        expect(runner.patchUi.sliderDefs).toEqual([]);
        await poll(runner, { [QUEUED]: 'applied' });
        expect(runner.patchUi.sliderDefs).toEqual([]);
    });
});

/** A run queued after `PLAYED`, its slider at `value`, that swaps in `sentSlots` alone. */
const queuedAfter = (value: number, sentSlots: string[]) =>
    ({
        ...PLAYED,
        route: 'slots',
        sentSlots,
        sliders: [{ ...SLIDER, value }],
        updateId: QUEUED + 1,
    }) as unknown as DSLExecuteResult;

describe('two runs queued at once', () => {
    test('settle independently: the one landing first shows first, and the earlier one landing later leaves it on screen', async () => {
        const runner = mountRunner();
        electronAPI.executeDSL.mockResolvedValueOnce(PLAYED);
        await act(() => runner.submit('NextBar'));
        electronAPI.executeDSL.mockResolvedValueOnce(
            queuedAfter(3, ['track:drums']),
        );
        await act(() => runner.submit('NextBeat'));

        await poll(runner, { [QUEUED]: 'pending', [QUEUED + 1]: 'applied' }, [
            'track:drums',
        ]);
        expect(runner.patchUi.sliderDefs).toEqual([{ ...SLIDER, value: 3 }]);

        await poll(runner, { [QUEUED]: 'applied' });
        expect(runner.patchUi.sliderDefs).toEqual([{ ...SLIDER, value: 3 }]);
        expect(
            electronAPI.synthesizer.updateOutcomes.mock.lastCall?.[0],
        ).toEqual([QUEUED]);
    });

    test('one cancelled leaves the other waiting to show', async () => {
        const runner = mountRunner();
        electronAPI.executeDSL.mockResolvedValueOnce(PLAYED);
        await act(() => runner.submit('NextBar'));
        electronAPI.executeDSL.mockResolvedValueOnce(
            queuedAfter(3, ['track:drums']),
        );
        await act(() => runner.submit('NextBeat'));

        await poll(runner, { [QUEUED]: 'cancelled' });
        expect(runner.runningBufferId).toBe('song.sl');
        expect(runner.patchUi.sliderDefs).toEqual([]);

        await poll(runner, { [QUEUED + 1]: 'applied' }, ['track:drums']);
        expect(runner.patchUi.sliderDefs).toEqual([{ ...SLIDER, value: 3 }]);
    });

    test('are both dropped by Stop', async () => {
        const runner = mountRunner();
        electronAPI.executeDSL.mockResolvedValueOnce(PLAYED);
        await act(() => runner.submit('NextBar'));
        electronAPI.executeDSL.mockResolvedValueOnce(
            queuedAfter(3, ['track:drums']),
        );
        await act(() => runner.submit('NextBeat'));
        await act(() => runner.stop());
        electronAPI.synthesizer.updateOutcomes.mockClear();
        await poll(runner, { [QUEUED]: 'applied', [QUEUED + 1]: 'applied' });
        expect(electronAPI.synthesizer.updateOutcomes).not.toHaveBeenCalled();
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

    // A slider moved before `getModuleParams` answers keeps its value.
    await act(() => runner.submit());
    act(() => runner.setSliderValue('slider-1', 1.25));
    await act(async () => {
        answer({ 'slider-1': { value: 4.5 } });
    });
    expect(runner.patchUi.sliderDefs[0].value).toBe(1.25);
});

/** A track's meter whose gain, pan and mute modules are named after it. */
const track = (key: string): VuMeterDef => ({
    baseChannel: 0,
    channels: 2,
    gain: { locked: false, moduleId: `gain-${key}`, value: 5 },
    key,
    label: null,
    moduleId: `tap-${key}`,
    mute: false,
    muteModuleId: `mute-${key}`,
    pan: { locked: false, moduleId: `pan-${key}`, value: 0 },
    portName: 'output',
    solo: false,
});

/** A run that played, showing tracks `lead` and `bass`. */
const MIXED = {
    appliedPatch: { vuMeters: [track('lead'), track('bass')] },
    success: true,
} as unknown as DSLExecuteResult;

test('shows the engine values of mixer dials on commit, and no mute from a closed gate', async () => {
    electronAPI.synthesizer.getModuleParams.mockResolvedValue({
        'gain-lead': { value: 3 },
        'mute-bass': { value: 0 },
    });
    const runner = mountRunner();
    electronAPI.executeDSL.mockResolvedValue(MIXED);
    await act(() => runner.submit());
    expect(mixer.store.output('lead')?.gain.value).toBe(3);
    expect(mixer.store.output('bass')?.mute).toBe(false);
});

test("shows the engine's gates of the patch it ran", async () => {
    const runner = mountRunner();
    electronAPI.executeDSL.mockResolvedValue({
        ...MIXED,
        mixerGates: { bass: false, lead: true },
    });
    await act(() => runner.submit());
    expect(Object.fromEntries(mixer.store.getSnapshot().gates)).toEqual({
        bass: false,
        lead: true,
    });
});

test('shows a solo clicked while the patch compiled once it plays', async () => {
    let played!: (result: DSLExecuteResult) => void;
    electronAPI.executeDSL.mockImplementation(
        () =>
            new Promise((resolve) => {
                played = resolve;
            }),
    );
    // The engine applies the solo on top of the patch, so lead's gate reads
    // closed.
    electronAPI.synthesizer.getModuleParams.mockResolvedValue({
        'mute-lead': { value: 0 },
    });
    const runner = mountRunner();
    mixer.commit([track('lead'), track('bass')], null, null);
    const submitted = act(() => runner.submit());
    mixer.tracks.toggle('bass', 'solo', false);
    played(MIXED);
    await submitted;
    expect(mixer.store.output('bass')?.solo).toBe(true);
    expect(mixer.store.output('lead')?.mute).toBe(false);
});
