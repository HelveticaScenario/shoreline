// @vitest-environment jsdom

import { act, createElement } from 'react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { mount } from '../../__tests__/mount';

const { electronAPI, inSession } = vi.hoisted(() => ({
    electronAPI: {
        audition: { returnPoint: vi.fn() },
        history: { source: vi.fn() },
        session: { playbackRun: vi.fn() },
    },
    inSession: { current: false },
}));
vi.mock('../../electronAPI', () => ({ default: electronAPI }));
vi.mock('../../session/sessionBridge', () => ({
    activeSessionBufferPath: (path: string | null | undefined) =>
        inSession.current && path?.startsWith('/ws/') ? path.slice(4) : null,
}));

import type { EditorBuffer } from '../../types/editor';
import { getErrorMessage } from '../../utils/errorUtils';
import { executeCommand, getCommand } from '../../keybindings/commands';
import { auditionNode, backToBuffer } from '../auditionActions';
import { useAuditionActions } from '../useAuditionActions';

const FILE = '/ws/song.sl';
const SONG: EditorBuffer = {
    content: 'bass: $saw(1) // saved',
    dirty: true,
    filePath: FILE,
    id: 'song',
    kind: 'file',
    savedContent: 'bass: $saw(1)',
};
const OTHER: EditorBuffer = {
    content: 'pad: $sine(1)',
    dirty: false,
    filePath: '/ws/other.sl',
    id: 'other',
    kind: 'file',
    savedContent: 'pad: $sine(1)',
};
const INTRO = { filePath: FILE, label: 'intro', nodeId: 'u1' };

const errors = { fail: vi.fn() };
const runner = {
    executeLocal: vi.fn(),
    liveText: (bufferId: string) =>
        bufferId === FILE
            ? 'bass: $saw(1) // live'
            : [SONG, OTHER].find((b) => b.filePath === bufferId)?.content,
    run: vi.fn(),
    runningBufferId: FILE as string | null,
    /** As the runner's: what the work throws is the run's error. */
    tracked: async (work: () => Promise<unknown>) => {
        await work().catch((err) =>
            errors.fail(getErrorMessage(err, 'Unknown error')),
        );
    },
};

function mountActions() {
    function Actions() {
        useAuditionActions({
            activeBufferId: FILE,
            buffers: [SONG, OTHER],
            runner,
        });
        return null;
    }
    mount(createElement(Actions));
}

/** Lets the action's promises settle. */
const settle = () => act(async () => {});

beforeEach(() => {
    vi.clearAllMocks();
    inSession.current = false;
    runner.executeLocal.mockResolvedValue(undefined);
    runner.run.mockResolvedValue(undefined);
    runner.runningBufferId = FILE;
});

describe('solo', () => {
    test("an audition plays the node's text as the buffer's, without its model", async () => {
        electronAPI.history.source.mockResolvedValue('bass: $saw(2)');
        mountActions();
        auditionNode(INTRO, 'NextBeat');
        await settle();
        expect(electronAPI.history.source).toHaveBeenCalledWith(FILE, 'u1');
        expect(runner.executeLocal).toHaveBeenCalledWith({
            audition: { label: 'intro', nodeId: 'u1' },
            bufferId: FILE,
            code: 'bass: $saw(2)',
            filePath: FILE,
            sourceId: 'song',
            trigger: 'NextBeat',
        });
    });

    test('an audition of a node gone from history says so', async () => {
        electronAPI.history.source.mockResolvedValue(null);
        mountActions();
        auditionNode(INTRO, 'NextBar');
        await settle();
        expect(runner.executeLocal).not.toHaveBeenCalled();
        expect(errors.fail).toHaveBeenCalledWith(
            expect.stringContaining("Couldn't play intro"),
        );
    });

    test("Back plays the return point as its buffer's, against the live text", async () => {
        electronAPI.audition.returnPoint.mockResolvedValue({
            source: 'pad: $sine(2)',
            sourceId: 'other',
        });
        mountActions();
        backToBuffer('NextBar');
        await settle();
        expect(runner.executeLocal).toHaveBeenCalledWith({
            bufferId: '/ws/other.sl',
            code: 'pad: $sine(2)',
            editorSource: 'pad: $sine(1)',
            filePath: '/ws/other.sl',
            sourceId: 'other',
            trigger: 'NextBar',
        });
    });

    test("Back of the active buffer reads the editor's text", async () => {
        electronAPI.audition.returnPoint.mockResolvedValue({
            source: 'bass: $saw(1)',
            sourceId: 'song',
        });
        mountActions();
        backToBuffer('NextBeat');
        await settle();
        expect(runner.executeLocal).toHaveBeenCalledWith(
            expect.objectContaining({
                editorSource: 'bass: $saw(1) // live',
                trigger: 'NextBeat',
            }),
        );
    });

    test('Back with no return point runs the buffer', async () => {
        electronAPI.audition.returnPoint.mockResolvedValue(null);
        mountActions();
        backToBuffer('NextBar');
        await settle();
        expect(runner.run).toHaveBeenCalledWith('NextBar');
        expect(runner.executeLocal).not.toHaveBeenCalled();
    });

    test('Back to Buffer is a command, at the next bar', async () => {
        electronAPI.audition.returnPoint.mockResolvedValue(null);
        mountActions();
        expect(getCommand('shoreline.auditionBack')?.metadata).toMatchObject({
            label: 'Back to Buffer',
        });
        executeCommand('shoreline.auditionBack');
        await settle();
        expect(runner.run).toHaveBeenCalledWith('NextBar');
    });
});

describe('in a session', () => {
    test('an audition goes to the host as a node run', async () => {
        inSession.current = true;
        mountActions();
        auditionNode(INTRO, 'NextBar');
        await settle();
        expect(electronAPI.session.playbackRun).toHaveBeenCalledWith(
            'song.sl',
            'NextBar',
            undefined,
            { kind: 'node', label: 'intro', nodeId: 'u1' },
        );
        expect(electronAPI.history.source).not.toHaveBeenCalled();
        expect(runner.executeLocal).not.toHaveBeenCalled();
    });

    test('Back goes to the host as a return run of the playing buffer', async () => {
        inSession.current = true;
        runner.runningBufferId = '/ws/other.sl';
        mountActions();
        backToBuffer('NextBeat');
        await settle();
        expect(electronAPI.session.playbackRun).toHaveBeenCalledWith(
            'other.sl',
            'NextBeat',
            undefined,
            { kind: 'return' },
        );
        expect(electronAPI.audition.returnPoint).not.toHaveBeenCalled();
    });

    test("the host's refusal is shown", async () => {
        inSession.current = true;
        electronAPI.session.playbackRun.mockRejectedValue(
            new Error('The history of song.sl has no version u1'),
        );
        mountActions();
        auditionNode(INTRO, 'NextBar');
        await settle();
        expect(errors.fail).toHaveBeenCalledWith(
            "Couldn't play intro: The history of song.sl has no version u1",
        );
    });
});
