// @vitest-environment jsdom

import { act, createElement } from 'react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { mount } from '../../../__tests__/mount';

const { electronAPI } = vi.hoisted(() => ({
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
}));
vi.mock('../../../electronAPI', () => ({ default: electronAPI }));
vi.mock('../../../session/sessionBridge', async (importActual) => ({
    ...(await importActual<object>()),
    isInMultiplayerSession: () => false,
}));
vi.mock('../../editGesture', () => ({ gestureOn: () => null }));
vi.mock('../../../keybindings/dispatch', () => ({
    getActiveEditor: () => null,
}));

import type { UpdateStatus } from '@modular/core';
import type { DSLExecuteResult } from '../../../../shared/ipcTypes';
import type { SessionPlaybackCommand } from '../../../../shared/sessionTypes';
import type { VuMeterDef } from '../../../../shared/dsl/vuMeterTypes';
import { auditionStore, IDLE_AUDITION } from '../../../audition/auditionState';
import type { EqPanelController } from '../../../eq/eqPanelController';
import type { KeyframesPanelController } from '../../../keyframes/keyframesPanelController';
import { MixerController } from '../../../mixer/MixerController';
import { getSlotRunState } from '../../slotRunState';
import { usePatchRunner } from '../usePatchRunner';

const BUFFER = '/ws/song.sl';
const SOURCE = 'bass: $saw(1)';
const INTRO = { label: 'intro', nodeId: 'u1' };
const SLIDER = {
    label: 'cutoff',
    max: 5,
    min: 0,
    moduleId: 'slider-1',
    value: 2,
};
const TRACK = {
    baseChannel: 0,
    channels: 2,
    gain: { locked: false, moduleId: 'gain-bass', value: 5 },
    key: 'bass',
    label: null,
    moduleId: 'tap-bass',
    mute: false,
    muteModuleId: 'mute-bass',
    pan: { locked: false, moduleId: 'pan-bass', value: 0 },
    portName: 'output',
    solo: false,
} satisfies VuMeterDef;

/** A run `updateId` that played one slider and track `bass`, updating its slot. */
const played = (updateId: number) =>
    ({
        appliedPatch: { modules: [], scopes: [], vuMeters: [TRACK] },
        sliders: [SLIDER],
        slotDiff: { updatedSlots: ['track:bass'] },
        success: true,
        updateId,
    }) as unknown as DSLExecuteResult;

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
    stage: () => ({
        decorations: null,
        defs: [],
        model: null,
        moduleIdRemap: {},
        params: new Map(),
    }),
};

let mixer: MixerController;

function mountRunner() {
    const runner = {} as ReturnType<typeof usePatchRunner>;
    mixer = new MixerController({
        setMixerMuteSolo: () => Promise.resolve({}),
        setModuleParam: () => Promise.resolve(),
    });
    function Runner() {
        Object.assign(
            runner,
            usePatchRunner({
                activeBufferId: BUFFER,
                activeSourceId: 'song',
                buffers: [],
                eqController: panel as unknown as EqPanelController,
                errors,
                getCode: () => SOURCE,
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

type Runner = ReturnType<typeof usePatchRunner>;

/** Runs `run` with the engine answering `result`. */
async function execute(
    runner: Runner,
    result: DSLExecuteResult,
    run: Parameters<Runner['executeLocal']>[0],
) {
    electronAPI.executeDSL.mockResolvedValueOnce(result);
    await act(() => runner.executeLocal(run));
}

const buffer = { bufferId: BUFFER, code: SOURCE, sourceId: 'song' };
const audition = (trigger?: 'NextBar') => ({
    ...buffer,
    audition: INTRO,
    code: 'bass: $saw(2)',
    filePath: BUFFER,
    trigger,
});

let polls = 0;

/** One transport poll, the engine answering each run's status in `statuses`. */
async function poll(runner: Runner, statuses: Record<number, UpdateStatus>) {
    electronAPI.synthesizer.updateOutcomes.mockImplementation((ids: number[]) =>
        Promise.resolve(
            ids.map((updateId) => ({
                firedSlots: [],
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
    auditionStore.set(IDLE_AUDITION);
});

describe('an audition', () => {
    test("is sent as one, with none of the editor's model", async () => {
        const runner = mountRunner();
        await execute(runner, played(1), audition());
        expect(electronAPI.executeDSL).toHaveBeenCalledWith({
            atBar: undefined,
            audition: INTRO,
            filePath: BUFFER,
            sessionSeq: undefined,
            source: 'bass: $saw(2)',
            sourceId: 'song',
            trigger: undefined,
        });
    });

    test('shows no controls or tracks and clears the slot state', async () => {
        const runner = mountRunner();
        await execute(runner, played(1), buffer);
        expect(runner.patchUi.sliderDefs).toEqual([SLIDER]);
        expect(mixer.store.output('bass')).toBeDefined();
        expect(getSlotRunState().bufferId).toBe(BUFFER);

        await execute(runner, played(2), audition());
        expect(runner.patchUi.sliderDefs).toEqual([]);
        expect(mixer.store.output('bass')).toBeUndefined();
        expect(getSlotRunState().bufferId).toBeNull();
        expect(runner.runningBufferId).toBe(BUFFER);
        expect(auditionStore.getSnapshot().sounding).toEqual(INTRO);
    });

    test('queued keeps the buffer on screen until it lands', async () => {
        const runner = mountRunner();
        await execute(runner, played(1), buffer);
        await execute(runner, played(2), audition('NextBar'));
        expect(auditionStore.getSnapshot()).toMatchObject({
            queued: INTRO,
            sounding: 'buffer',
        });
        expect(runner.patchUi.sliderDefs).toEqual([SLIDER]);
        expect(getSlotRunState().bufferId).toBe(BUFFER);

        await poll(runner, { 2: 'applied' });
        expect(runner.patchUi.sliderDefs).toEqual([]);
        expect(getSlotRunState().bufferId).toBeNull();
        expect(auditionStore.getSnapshot()).toMatchObject({
            queued: null,
            sounding: INTRO,
        });
    });

    test('that fails says so plainly, at no editor position', async () => {
        const runner = mountRunner();
        await execute(
            runner,
            {
                errorMessage: 'no such module $old',
                success: false,
            } as DSLExecuteResult,
            audition(),
        );
        expect(errors.showFailure).not.toHaveBeenCalled();
        expect(errors.fail).toHaveBeenCalledWith(
            "Couldn't play intro: no such module $old",
        );
        expect(auditionStore.getSnapshot().sounding).toBeNull();
    });

    test('ends with a buffer run', async () => {
        const runner = mountRunner();
        await execute(runner, played(1), audition());
        await execute(runner, played(2), buffer);
        expect(auditionStore.getSnapshot().sounding).toBe('buffer');
        expect(runner.patchUi.sliderDefs).toEqual([SLIDER]);
    });

    test('ends when Back lands, and keeps sounding when Back is cancelled', async () => {
        const runner = mountRunner();
        await execute(runner, played(1), audition());
        await execute(runner, played(2), { ...buffer, trigger: 'NextBar' });
        expect(auditionStore.getSnapshot().queued).toBe('buffer');
        await poll(runner, { 2: 'cancelled' });
        expect(auditionStore.getSnapshot()).toMatchObject({
            queued: null,
            sounding: INTRO,
        });

        await execute(runner, played(3), { ...buffer, trigger: 'NextBar' });
        await poll(runner, { 3: 'applied' });
        expect(auditionStore.getSnapshot().sounding).toBe('buffer');
    });

    test('ends with Stop', async () => {
        const runner = mountRunner();
        await execute(runner, played(1), audition());
        await act(() => runner.stopLocal());
        expect(auditionStore.getSnapshot().sounding).toBeNull();
    });
});

test("a session's audition command plays its mark with no editor text", async () => {
    const runner = mountRunner();
    electronAPI.executeDSL.mockResolvedValue(played(1));
    const command = {
        atBar: 9,
        audition: { ...INTRO, by: 'Ana' },
        bufferPath: BUFFER,
        kind: 'run',
        seq: 4,
        source: 'bass: $saw(2)',
        trigger: 'NextBar',
    } as unknown as SessionPlaybackCommand;
    await act(async () => {
        runner.applySessionPlayback(command);
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const sent = electronAPI.executeDSL.mock.lastCall?.[0];
    expect(sent).toMatchObject({
        atBar: 9,
        audition: { ...INTRO, by: 'Ana' },
        source: 'bass: $saw(2)',
    });
    expect(sent).not.toHaveProperty('editorSource');
    expect(sent).not.toHaveProperty('uri');
    expect(auditionStore.getSnapshot().queued).toEqual({
        ...INTRO,
        by: 'Ana',
    });
});

test("a session's song command plays with its mark and shows nothing of its own", async () => {
    const runner = mountRunner();
    electronAPI.executeDSL.mockResolvedValue(played(1));
    const before = auditionStore.getSnapshot();
    const slotRun = getSlotRunState();
    const command = {
        atBar: 7,
        bufferPath: BUFFER,
        kind: 'run',
        senderId: 'shoreline:song',
        seq: 5,
        song: { cue: 2, runId: 1 },
        source: 'bass: $saw(3)',
        trigger: 'NextBar',
    } as unknown as SessionPlaybackCommand;
    await act(async () => {
        runner.applySessionPlayback(command);
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(electronAPI.executeDSL.mock.lastCall?.[0]).toEqual({
        atBar: 7,
        filePath: BUFFER,
        sessionSeq: 5,
        song: { cue: 2, runId: 1 },
        source: 'bass: $saw(3)',
        sourceId: BUFFER,
        trigger: 'NextBar',
    });
    expect(auditionStore.getSnapshot()).toBe(before);
    expect(getSlotRunState()).toBe(slotRun);
});
