// @vitest-environment jsdom

import { act, createElement } from 'react';
import { beforeEach, describe, expect, onTestFinished, test, vi } from 'vitest';
import { mount } from '../../../__tests__/mount';
import { realTextModel } from '../../__tests__/textModel';

const { electronAPI, editorNow, inSession, isGuest } = vi.hoisted(() => ({
    editorNow: { current: null as unknown },
    electronAPI: {
        executeDSL: vi.fn(),
        getStandingRuns: vi.fn(),
        languageServer: { patchClosed: vi.fn() },
        session: { cancelQueuedRun: vi.fn(), playbackRun: vi.fn() },
        synthesizer: {
            cancelQueuedUpdate: vi.fn(),
            getModuleParams: vi.fn(),
            getTransportState: vi.fn(),
            stop: vi.fn(),
        },
    },
    inSession: { current: false },
    isGuest: { current: false },
}));
vi.mock('../../../electronAPI', () => ({ default: electronAPI }));
vi.mock('../../../session/sessionBridge', async (importActual) => ({
    ...(await importActual<object>()),
    activeSessionBufferPath: (bufferId: string) =>
        inSession.current ? bufferId : null,
    isGuestSession: () => isGuest.current,
    isInMultiplayerSession: () => inSession.current,
    toSessionBufferPath: (bufferId: string) => bufferId,
}));
// The mixer writes no code here, so the editor stays out.
vi.mock('../../editGesture', () => ({ gestureOn: () => null }));
vi.mock('../../../keybindings/dispatch', () => ({
    getActiveEditor: () => editorNow.current,
}));

import type { DSLExecuteResult } from '../../../../shared/ipcTypes';
import type { VuMeterDef } from '../../../../shared/dsl/vuMeterTypes';
import type { EqPanelController } from '../../../eq/eqPanelController';
import type { KeyframesPanelController } from '../../../keyframes/keyframesPanelController';
import { MixerController } from '../../../mixer/MixerController';
import {
    clearSlotRunState,
    getSlotRunState,
    syncCommittedControlIntent,
} from '../../slotRunState';
import { readRunBuffers } from '../../runBuffers';
import { usePatchRunner } from '../usePatchRunner';

const PATCH = 'file:///song.sl.mts';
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
const panel = {
    commit: vi.fn(),
    discardPending: vi.fn(),
    flushCode: vi.fn(),
    stage: () => [],
};

/** The mixer of the runner `mountRunner` last mounted. */
let mixer: MixerController;

/** A mounted runner, whose fields follow each render. */
function mountRunner(getCode = () => 'kick: $saw(1)') {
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
                buffers: [],
                eqController: panel as unknown as EqPanelController,
                errors,
                getCode,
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

/** The transport after the audio thread applied or cancelled updates. */
const transport = (applied: number, cancelled = 0) =>
    ({
        lastAppliedUpdateId: applied,
        lastCancelledUpdateId: cancelled,
    }) as never;

beforeEach(() => {
    vi.clearAllMocks();
    window.sessionStorage.clear();
    electronAPI.synthesizer.getModuleParams.mockResolvedValue({});
    editorNow.current = null;
    inSession.current = false;
    isGuest.current = false;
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

    test('compiles what a drag still in flight writes', async () => {
        let code = 'kick: $saw(1)';
        panel.flushCode.mockImplementationOnce(() => {
            code = 'kick: $saw(2)';
        });
        const runner = mountRunner(() => code);
        electronAPI.executeDSL.mockResolvedValue(PLAYED);
        await act(() => runner.submit());
        expect(electronAPI.executeDSL).toHaveBeenCalledWith(
            expect.objectContaining({ source: 'kick: $saw(2)' }),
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

describe('cancelling the queued update', () => {
    const run = {
        atBar: 4,
        bufferPath: 'song.sl',
        clock: {} as never,
        kind: 'run',
        senderId: 'sam',
        seq: 2,
        source: 'kick: $saw(2)',
        trigger: 'NextBar',
    } as const;
    /** What plays before `run`, which `cancel` returns to. */
    const playing = {
        ...run,
        seq: 1,
        source: 'kick: $saw(1)',
        trigger: 'Immediate',
    } as const;
    const cancel = {
        clock: {} as never,
        kind: 'cancel',
        playing: { bufferPath: 'song.sl', seq: 1, source: 'kick: $saw(1)' },
        senderId: 'sam',
        seq: 3,
    } as const;
    const returnedTo = () =>
        electronAPI.executeDSL.mock.calls
            .map(([params]) => params)
            .filter((params) => params.trigger === 'Immediate')
            .map((params) => params.source);
    /** Has the next compile end only with `finish`. */
    const holdCompile = () => {
        const { promise, resolve: finish } = Promise.withResolvers<unknown>();
        electronAPI.executeDSL.mockReturnValueOnce(promise);
        return { finish };
    };

    beforeEach(() => {
        electronAPI.executeDSL.mockResolvedValue(PLAYED);
        electronAPI.synthesizer.cancelQueuedUpdate.mockResolvedValue(undefined);
        electronAPI.synthesizer.getTransportState.mockResolvedValue(
            transport(0),
        );
    });

    test('drops it on every peer, which play on', async () => {
        inSession.current = true;
        const runner = mountRunner();
        await act(async () => runner.applySessionPlayback(playing));
        electronAPI.executeDSL.mockClear();
        await act(async () => runner.applySessionPlayback(run));
        await act(async () => runner.applySessionPlayback(cancel));
        expect(
            electronAPI.synthesizer.cancelQueuedUpdate,
        ).toHaveBeenCalledOnce();
        await act(async () => runner.settleQueuedUpdate(transport(0, QUEUED)));
        expect(returnedTo()).toEqual([]);
        expect(runner.runningBufferId).toBe('song.sl');
    });

    test('starts what plays for someone who joined while it waited', async () => {
        inSession.current = true;
        isGuest.current = true;
        const runner = mountRunner();
        await act(async () => runner.applySessionPlayback(run));
        await act(async () => runner.applySessionPlayback(cancel));
        await act(async () => runner.settleQueuedUpdate(transport(0, QUEUED)));
        expect(returnedTo()).toEqual(['kick: $saw(1)']);
        expect(runner.runningBufferId).toBe('song.sl');
    });

    test('needs no frame to settle, as a hidden window draws none', async () => {
        vi.useFakeTimers();
        onTestFinished(() => void vi.useRealTimers());
        inSession.current = true;
        isGuest.current = true;
        const runner = mountRunner();
        const { getTransportState } = electronAPI.synthesizer;
        await act(async () => runner.applySessionPlayback(run));
        await act(async () => runner.applySessionPlayback(cancel));
        expect(returnedTo()).toEqual([]);
        getTransportState.mockResolvedValue(transport(0, QUEUED));
        await act(() => vi.advanceTimersByTimeAsync(1_000));
        expect(returnedTo()).toEqual(['kick: $saw(1)']);
        expect(getTransportState).toHaveBeenCalledTimes(2);
    });

    test('replaces what a guest played on their own', async () => {
        const runner = mountRunner();
        await act(() => runner.submit());
        inSession.current = true;
        isGuest.current = true;
        await act(async () => runner.applySessionPlayback(run));
        await act(async () => runner.applySessionPlayback(cancel));
        await act(async () => runner.settleQueuedUpdate(transport(0, QUEUED)));
        expect(returnedTo()).toEqual(['kick: $saw(1)']);
    });

    test('keeps what a host was already playing when they began', async () => {
        const runner = mountRunner();
        await act(() => runner.submit());
        inSession.current = true;
        await act(async () => runner.applySessionPlayback(run));
        await act(async () => runner.applySessionPlayback(cancel));
        await act(async () => runner.settleQueuedUpdate(transport(0, QUEUED)));
        expect(returnedTo()).toEqual([]);
    });

    test('plays on when it was still compiling', async () => {
        inSession.current = true;
        const runner = mountRunner();
        await act(async () => runner.applySessionPlayback(playing));
        electronAPI.executeDSL.mockClear();
        const { finish } = holdCompile();
        await act(async () => runner.applySessionPlayback(run));
        await act(async () => runner.applySessionPlayback(cancel));
        expect(
            electronAPI.synthesizer.cancelQueuedUpdate,
        ).toHaveBeenCalledOnce();
        await act(async () => finish({ cancelled: true, success: false }));
        expect(returnedTo()).toEqual([]);
        await act(async () => runner.applySessionPlayback({ ...run, seq: 4 }));
        await act(async () => runner.settleQueuedUpdate(transport(QUEUED)));
        expect(returnedTo()).toEqual([]);
    });

    test('starts what plays for someone who joined while it compiled', async () => {
        inSession.current = true;
        isGuest.current = true;
        const runner = mountRunner();
        const { finish } = holdCompile();
        await act(async () => runner.applySessionPlayback(run));
        await act(async () => runner.applySessionPlayback(cancel));
        expect(returnedTo()).toEqual([]);
        await act(async () => finish({ cancelled: true, success: false }));
        expect(returnedTo()).toEqual(['kick: $saw(1)']);
    });

    test('returns to what played when the engine applied it first', async () => {
        inSession.current = true;
        const runner = mountRunner();
        await act(async () => runner.applySessionPlayback(run));
        await act(async () => runner.applySessionPlayback(cancel));
        await act(async () => runner.settleQueuedUpdate(transport(QUEUED)));
        expect(returnedTo()).toEqual(['kick: $saw(1)']);
    });

    test('returns to what played when it already plays here', async () => {
        inSession.current = true;
        const runner = mountRunner();
        await act(async () => runner.applySessionPlayback(run));
        await act(async () => runner.settleQueuedUpdate(transport(QUEUED)));
        await act(async () => runner.applySessionPlayback(cancel));
        expect(returnedTo()).toEqual(['kick: $saw(1)']);
        expect(
            electronAPI.synthesizer.cancelQueuedUpdate,
        ).not.toHaveBeenCalled();
    });

    test('a later run is not taken back', async () => {
        inSession.current = true;
        const runner = mountRunner();
        await act(async () => runner.applySessionPlayback(run));
        await act(async () => runner.applySessionPlayback(cancel));
        electronAPI.executeDSL.mockResolvedValue({ ...PLAYED, updateId: 8 });
        await act(async () => runner.applySessionPlayback({ ...run, seq: 4 }));
        await act(async () => runner.settleQueuedUpdate(transport(8)));
        expect(returnedTo()).toEqual([]);
    });

    test.each([
        ['cancelled', null],
        ['late', 'Too late to cancel: the update is about to play'],
        ['none', 'You can only cancel your own updates'],
    ])('asks the host in a session: %s', async (outcome, told) => {
        inSession.current = true;
        const runner = mountRunner();
        await act(async () => runner.applySessionPlayback(run));
        electronAPI.session.cancelQueuedRun.mockResolvedValue(outcome);
        expect(await runner.cancelQueuedUpdate()).toBe(told);
        expect(
            electronAPI.synthesizer.cancelQueuedUpdate,
        ).not.toHaveBeenCalled();
    });

    test('is the engine’s own outside one', async () => {
        const runner = mountRunner();
        expect(await runner.cancelQueuedUpdate()).toBeNull();
        expect(
            electronAPI.synthesizer.cancelQueuedUpdate,
        ).toHaveBeenCalledOnce();
        expect(electronAPI.session.cancelQueuedRun).not.toHaveBeenCalled();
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
        await act(async () => runner.settleQueuedUpdate(transport(QUEUED)));
        expect(runner.patchUi.sliderDefs).toEqual([SLIDER]);
    });

    test('waits for apply when the engine queues an immediate run (e.g. Link buffer switch)', async () => {
        const runner = mountRunner();
        electronAPI.executeDSL.mockResolvedValue({ ...PLAYED, queued: true });
        await act(() => runner.submit());
        expect(runner.patchUi.sliderDefs).toEqual([]);
        expect(electronAPI.synthesizer.getModuleParams).not.toHaveBeenCalled();
        await act(async () => runner.settleQueuedUpdate(transport(QUEUED)));
        expect(runner.patchUi.sliderDefs).toEqual([SLIDER]);
        expect(electronAPI.synthesizer.getModuleParams).toHaveBeenCalledOnce();
    });

    test('clears the errors only once the audio thread applies it', async () => {
        const runner = mountRunner();
        electronAPI.executeDSL.mockResolvedValue(PLAYED);
        await act(() => runner.submit('NextBar'));
        expect(errors.clear).not.toHaveBeenCalled();
        await act(async () => runner.settleQueuedUpdate(transport(QUEUED)));
        expect(errors.clear).toHaveBeenCalled();
        expect(errors.fail).not.toHaveBeenCalled();
    });

    test('keeps a control moved while it waits as already applied', async () => {
        clearSlotRunState();
        const level = (value: number) =>
            `kick: $saw(1).gain($slider('level', ${value}, 0, 5))`;
        const runner = mountRunner(() => level(1));
        electronAPI.executeDSL.mockResolvedValue({
            ...PLAYED,
            slotDiff: {
                addedSlots: ['track:kick'],
                removedSlots: [],
                unchangedSlots: [],
                updatedSlots: [],
            },
        });
        await act(() => runner.submit());
        await act(() => runner.submit('NextBar'));
        syncCommittedControlIntent('song.sl', {
            bufferPath: 'song.sl',
            group: ['kick'],
            kind: 'slider',
            label: 'level',
            value: 3,
        });
        await act(async () => runner.settleQueuedUpdate(transport(QUEUED)));
        expect(getSlotRunState().committedSources.get('track:kick')).toBe(
            level(3),
        );
    });

    test("keeps the mixer's edits on the playing patch's buffer until it applies", async () => {
        inSession.current = true;
        const runner = mountRunner();
        electronAPI.executeDSL.mockResolvedValue(PLAYED);
        const play = (bufferPath: string, trigger: 'Immediate' | 'NextBar') =>
            act(async () =>
                runner.applySessionPlayback({
                    bufferPath,
                    kind: 'run',
                    source: 'kick: $saw(1)',
                    trigger,
                } as never),
            );
        await play('song.sl', 'Immediate');
        await play('other.sl', 'NextBar');
        expect(mixer.edits.getSessionBufferPath()).toBe('song.sl');
        await act(async () => runner.settleQueuedUpdate(transport(QUEUED)));
        expect(mixer.edits.getSessionBufferPath()).toBe('other.sl');
    });

    test("that is cancelled keeps the playing patch's errors", async () => {
        const runner = mountRunner();
        electronAPI.executeDSL.mockResolvedValue(PLAYED);
        await act(() => runner.submit('NextBar'));
        act(() => runner.settleQueuedUpdate(transport(0, QUEUED)));
        expect(errors.clear).not.toHaveBeenCalled();
        expect(errors.fail).not.toHaveBeenCalled();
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

describe('a patch playing before the window loaded', () => {
    const SONG = { bufferId: 'song.sl', sourceId: 'song' };
    const OTHER = { bufferId: 'other.sl', sourceId: 'other' };
    const standing = (result: DSLExecuteResult, sourceId = 'song') => ({
        result,
        source: 'kick: $saw(1)',
        sourceId,
    });

    test('is shown as it plays, with none of its code marked as new', async () => {
        const { runner } = opened();
        const solo = { ...track('lead'), solo: true };
        electronAPI.getStandingRuns.mockResolvedValue([
            standing({
                ...MIXED,
                appliedPatch: { vuMeters: [solo] },
                slotDiff: { addedSlots: ['kick'], updatedSlots: [] },
            } as unknown as DSLExecuteResult),
        ]);
        await act(() => runner.pickUp([SONG]));
        expect(electronAPI.getStandingRuns).toHaveBeenCalledWith({
            editor: {
                source: 'kick: $saw(1)',
                sourceId: 'song',
                uri: PATCH,
                version: 1,
            },
        });
        expect(mixer.store.outputs).toEqual([solo]);
        expect(runner.shownBufferId).toBe('song.sl');
        expect(runner.running).toEqual(SONG);
        expect(getSlotRunState().changedSlotIds.size).toBe(0);
        expect(readRunBuffers()).toEqual([SONG, SONG]);
    });

    test('gives way at its bar to the update that was waiting', async () => {
        const { runner } = opened();
        electronAPI.getStandingRuns.mockResolvedValue([
            standing(MIXED),
            standing({ ...PLAYED, queued: true }, 'other'),
        ]);
        await act(() => runner.pickUp([SONG, OTHER]));
        expect(runner.shownBufferId).toBe('song.sl');
        expect(readRunBuffers()).toEqual([SONG, OTHER]);
        act(() => runner.settleQueuedUpdate(transport(QUEUED)));
        expect(runner.shownBufferId).toBe('other.sl');
    });

    test('stays off screen once this window has run a patch', async () => {
        const { runner } = opened();
        let answer!: (runs: unknown[]) => void;
        electronAPI.getStandingRuns.mockReturnValue(
            new Promise((resolve) => {
                answer = resolve;
            }),
        );
        const pickedUp = runner.pickUp([SONG]);
        electronAPI.executeDSL.mockResolvedValue(PLAYED);
        await act(() => runner.submit());
        answer([standing(MIXED)]);
        await act(() => pickedUp);
        expect(mixer.store.outputs).toEqual([]);
        expect(runner.patchUi.sliderDefs).toEqual([SLIDER]);
    });
});
