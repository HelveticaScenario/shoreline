import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SemanticControlIntent } from '../../../shared/sessionTypes';

vi.mock('../../components/monaco/languageServer/formatStatement', () => ({
    requestStatementFormat: vi.fn(async () => null),
}));

import {
    formatPath,
    unformatPath,
} from '../../components/monaco/monacoHelpers';
import { createScopeConfigWriter } from '../../components/monaco/scopeZoneSourceEdits';
import { MixerController } from '../../mixer/MixerController';
import {
    fromSessionBufferPath,
    modelUriToSessionBufferPath,
    setSessionSnapshot,
    toSessionBufferPath,
} from '../sessionBridge';

/** Stub the preload session API that `sessionBridge` calls. */
function stubCommitControl(
    commitControl: (intent: SemanticControlIntent) => Promise<unknown>,
    setControlLock: (
        bufferPath: string,
        controlId: string,
        locked: boolean,
    ) => Promise<void> = async () => {},
): void {
    vi.stubGlobal('window', {
        electronAPI: {
            session: {
                commitControl,
                sendLiveControl: async () => {},
                setControlLock,
            },
        },
    });
}

function connectSession(workspaceRoot = '/tmp/session-ws'): void {
    setSessionSnapshot({
        clockOffsetMs: 0,
        fileTree: [],
        hostName: 'Alice',
        peers: [],
        role: 'guest',
        roomCode: 'reef-tide-a1b2c3d4',
        selfId: 'guest-1',
        selfName: 'Bob',
        status: 'connected',
        workspaceRoot,
    });
}

describe('sessionBridge path normalization', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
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

    it('strips virtual .mts suffix from Monaco URIs while preserving .json and rejecting untitled buffers', () => {
        connectSession('/tmp/session-ws');

        expect(unformatPath(formatPath('/tmp/session-ws/main.sl'))).toBe(
            '/tmp/session-ws/main.sl',
        );
        expect(unformatPath(formatPath('/tmp/session-ws/config.json'))).toBe(
            '/tmp/session-ws/config.json',
        );

        const slUriPath = formatPath('/tmp/session-ws/sub/main.sl').slice(
            'file://'.length,
        );
        expect(
            modelUriToSessionBufferPath({ fsPath: slUriPath, path: slUriPath }),
        ).toBe('sub/main.sl');

        // Untitled buffers map to canonical `untitled:<n>` session paths,
        // distinct from real workspace files named `untitled-1.sl`.
        expect(toSessionBufferPath('untitled-1')).toBe('untitled:1');
        expect(toSessionBufferPath('/untitled-2')).toBe('untitled:2');
        expect(toSessionBufferPath('untitled:1')).toBe('untitled:1');
        expect(fromSessionBufferPath('untitled:1')).toBe('untitled-1');
        expect(toSessionBufferPath('/tmp/session-ws/untitled-1.sl')).toBe(
            'untitled-1.sl',
        );
        expect(
            modelUriToSessionBufferPath({
                fsPath: '/untitled-1.mts',
                path: '/untitled-1.mts',
            }),
        ).toBe('untitled:1');

        // Out-of-workspace files return null.
        expect(toSessionBufferPath('/other/keybindings.json')).toBeNull();

        // POSIX round-trip via fromSessionBufferPath.
        expect(fromSessionBufferPath('sub/main.sl')).toBe(
            '/tmp/session-ws/sub/main.sl',
        );
    });

    it('normalizes Windows drive letter casing and backslashes consistently', () => {
        connectSession('C:\\Users\\alice\\ws');
        expect(toSessionBufferPath('c:\\Users\\alice\\ws\\songs\\a.sl')).toBe(
            'songs/a.sl',
        );
        expect(
            modelUriToSessionBufferPath({
                fsPath: 'c:\\Users\\alice\\ws\\songs\\a.sl.mts',
                path: '/c:/Users/alice/ws/songs/a.sl.mts',
            }),
        ).toBe('songs/a.sl');
        // Matches `toAbsoluteWorkspacePath(workspaceRoot, 'songs/a.sl')` exactly on Windows.
        expect(fromSessionBufferPath('songs/a.sl')).toBe(
            'C:\\Users\\alice\\ws/songs/a.sl',
        );
    });
});

describe('deferred multiplayer live controls', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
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

    it('updates local mixer audio live during drag, strips .mts, targets the running patch file even from another tab, and leaves audio alone on codeOnly', () => {
        const commitControlMock = vi.fn(
            async (_intent: SemanticControlIntent) => ({ applied: true }),
        );
        stubCommitControl(commitControlMock);
        connectSession('/tmp/session-ws');

        const setModuleParam = vi.fn(async () => {});
        const setMixerMuteSolo = vi.fn(async () => ({}));
        const mixer = new MixerController({
            setMixerMuteSolo,
            setModuleParam,
            setVideoStrip: vi.fn(),
        });

        const pushEditOperations = vi.fn();
        // Active tab is other.sl, while the running patch is main.sl!
        const otherUriPath = formatPath('/tmp/session-ws/other.sl').slice(
            'file://'.length,
        );
        const fakeEditor = {
            getModel: () => ({
                getValue: () => "lead: $sine('c4')",
                isDisposed: () => false,
                pushEditOperations,
                uri: {
                    fsPath: otherUriPath,
                    path: otherUriPath,
                },
            }),
            getSelections: () => [],
        };
        mixer.edits.attachEditor(fakeEditor as never);
        mixer.commit({
            anchors: null,
            bufferPath: '/tmp/session-ws/main.sl',
            outputs: [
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
            sourceId: 'source-uuid-1',
            videoStrips: [],
        });

        // A code-only gesture does not change local audio.
        mixer.gain.change('bass', -3, true);
        expect(setModuleParam).not.toHaveBeenCalled();
        mixer.gain.commit('bass', true);
        expect(commitControlMock).toHaveBeenCalledWith(
            expect.objectContaining({
                action: expect.objectContaining({ type: 'gain' }),
                bufferPath: 'main.sl',
                kind: 'mixer',
                trackKey: 'bass',
            }),
        );
        commitControlMock.mockClear();

        // A live drag plays at once, never writes to Monaco,
        // and sends no commit mid-drag.
        mixer.gain.change('bass', -6, false);
        expect(setModuleParam).toHaveBeenCalledTimes(1);
        expect(pushEditOperations).not.toHaveBeenCalled();
        expect(commitControlMock).not.toHaveBeenCalled();

        // Flushing during multiplayer never writes directly to Monaco.
        mixer.edits.flush();
        expect(pushEditOperations).not.toHaveBeenCalled();

        // Mouse-up commits a semantic mixer gain intent targeting main.sl (NOT other.sl!).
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

        // Single-property mute toggle sends `{ type: 'state', prop: 'mute', value: true }`.
        commitControlMock.mockClear();
        mixer.tracks.toggle('bass', 'mute', false);
        expect(setMixerMuteSolo).toHaveBeenCalledWith(
            undefined,
            'bass',
            true,
            undefined,
        );
        expect(commitControlMock).toHaveBeenCalledWith(
            expect.objectContaining({
                action: { prop: 'mute', type: 'state', value: true },
                bufferPath: 'main.sl',
                kind: 'mixer',
                trackKey: 'bass',
            }),
        );
    });

    it('releases a mixer drag a peer took over, so the next drag requests the lock again', () => {
        const locks: boolean[] = [];
        stubCommitControl(
            async () => ({ applied: true }),
            async (_path, _id, locked) => {
                locks.push(locked);
            },
        );
        connectSession('/tmp/session-ws');
        const mixer = new MixerController({
            setMixerMuteSolo: vi.fn(),
            setModuleParam: vi.fn(),
            setVideoStrip: vi.fn(),
        });
        mixer.commit({
            anchors: null,
            bufferPath: '/tmp/session-ws/main.sl',
            outputs: [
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
            sourceId: 'source-uuid-1',
            videoStrips: [],
        });
        mixer.edits.setControlLock('bass', 'gain', true);
        mixer.gain.change('bass', -6, false);
        mixer.edits.cancelDrag('bass', 'gain');
        mixer.edits.setControlLock('bass', 'gain', true);
        expect(locks).toEqual([true, false, true]);
    });

    it("commits scope config edits through the Host, under a .mts model's own path", () => {
        const commitControlMock = vi.fn(
            async (_intent: SemanticControlIntent) => ({ applied: true }),
        );
        stubCommitControl(commitControlMock);
        connectSession('/tmp/session-ws');

        const source = "out: $saw('c2').scope({ height: 80 })";
        const scopeOffset = source.indexOf('.scope(');
        const pushEditOperations = vi.fn();
        const slUriPath = formatPath('/tmp/session-ws/main.sl').slice(
            'file://'.length,
        );
        const fakeEditor = {
            getModel: () => ({
                getOffsetAt: () => scopeOffset,
                getValue: () => source,
                pushEditOperations,
                uri: { fsPath: slUriPath, path: slUriPath },
            }),
            getSelections: () => [],
        };
        const writeScope = createScopeConfigWriter(
            fakeEditor as never,
            () =>
                ({
                    getStartPosition: () => ({ column: 1, lineNumber: 1 }),
                    isEmpty: () => false,
                }) as never,
        );

        writeScope(0, { height: 160 });
        expect(pushEditOperations).not.toHaveBeenCalled();
        expect(commitControlMock).toHaveBeenCalledWith({
            anchorOffset: scopeOffset,
            anchorRelPos: undefined,
            bufferPath: 'main.sl',
            kind: 'scope',
            patch: { height: 160 },
        });
    });
});
