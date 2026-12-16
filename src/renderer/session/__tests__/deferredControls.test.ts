import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SemanticControlIntent } from '../../../shared/sessionTypes';

vi.mock('../../components/monaco/languageServer/formatStatement', () => ({
    requestStatementFormat: vi.fn(async () => null),
}));

import { MixerController } from '../../mixer/MixerController';
import {
    clearLocalControlsDiverged,
    getSessionBridgeState,
    setControlCommitHandler,
    setSessionSnapshot,
} from '../sessionBridge';

describe('deferred multiplayer live controls', () => {
    afterEach(() => {
        setControlCommitHandler(null);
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

    it('updates local mixer audio live during drag, writes zero code mid-drag, marks diverged, and sends semantic commit on release', () => {
        const commitControlMock = vi.fn(
            async (_intent: SemanticControlIntent) => ({ applied: true }),
        );
        setControlCommitHandler(commitControlMock);
        setSessionSnapshot({
            clockOffsetMs: 0,
            fileTree: [],
            hostName: 'Alice',
            peers: [],
            role: 'guest',
            roomCode: 'reef-1234-tide',
            selfId: 'guest-1',
            selfName: 'Bob',
            status: 'connected',
            workspaceRoot: '/tmp/session-ws',
        });

        const setModuleParam = vi.fn(async () => {});
        const mixer = new MixerController({ setModuleParam });

        const pushEditOperations = vi.fn();
        const fakeEditor = {
            getModel: () => ({
                getValue: () => "bass: $saw('c2')",
                isDisposed: () => false,
                pushEditOperations,
                uri: {
                    fsPath: '/tmp/session-ws/main.sl',
                    path: '/tmp/session-ws/main.sl',
                },
            }),
            getSelections: () => [],
        };
        mixer.edits.attachEditor(fakeEditor as never);
        mixer.edits.setVisibleBuffer('/tmp/session-ws/main.sl');
        mixer.commit(
            [
                {
                    baseChannel: 0,
                    channels: 2,
                    gain: { locked: false, moduleId: 'gain_1', value: 5 },
                    isBus: false,
                    key: 'bass',
                    label: 'bass',
                    main: false,
                    moduleId: 'vu_1',
                    mute: false,
                    muteModuleId: 'mute_1',
                    pan: { locked: false, moduleId: 'pan_1', value: 0 },
                    portName: 'output',
                    sends: [],
                    solo: false,
                },
            ],
            null,
            '/tmp/session-ws/main.sl',
        );

        // Dragging fader updates local engine immediately, never mutates Monaco,
        // sends zero network commits mid-drag, and flags local divergence.
        mixer.gain.change('bass', -6, false);
        expect(setModuleParam).toHaveBeenCalledTimes(1);
        expect(pushEditOperations).not.toHaveBeenCalled();
        expect(commitControlMock).not.toHaveBeenCalled();
        expect(getSessionBridgeState().diverged).toBe(true);

        // Mouse-up commits a semantic mixer gain intent to the host.
        mixer.gain.commit('bass', false);
        expect(pushEditOperations).not.toHaveBeenCalled();
        expect(commitControlMock).toHaveBeenCalledTimes(1);
        expect(commitControlMock).toHaveBeenCalledWith(
            expect.objectContaining({
                action: expect.objectContaining({ type: 'gain' }),
                bufferPath: 'main.sl',
                kind: 'mixer',
                trackKey: 'bass',
            }),
        );

        // Synced Update clears the divergence indicator.
        clearLocalControlsDiverged();
        expect(getSessionBridgeState().diverged).toBe(false);
    });
});
