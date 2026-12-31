/**
 * Two renderers in one process, each on its own copy of the renderer
 * modules, talking over a message queue standing in for Electron IPC to a
 * real `SessionManager`; the two managers meet over an in-memory swarm.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import * as fsp from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { vi } from 'vitest';
import { URI } from '@codingame/monaco-vscode-api/vscode/vs/base/common/uri';
import type {
    SessionControlApplyEvent,
    SessionNotice,
    SessionPathDeletedEvent,
    SessionPathRenamedEvent,
    SessionPlaybackCommand,
    SessionSnapshot,
    EditKind,
} from '../../../shared/sessionTypes';
import { registerSessionEditingHandlers } from '../../../main/sessionEditingIpcHandlers';
import { SessionManager } from '../../../main/session/sessionManager';
import { makeBridge } from '../../../main/session/__tests__/sessionPeerDocs';
import { readWorkspaceTree } from '../../../main/workspaceTree';
import type { ElectronAPI } from '../../../preload/preload';
import { SESSION_EDITING_CHANNELS } from '../../../shared/sessionEditingIpc';
import { EditorSurface, fileUri, type TextModel } from './editorSurface';
import { MessageQueue, RendererEvent } from './inMemoryIpc';
import {
    CODE_STYLE,
    loadRendererModules,
    PeerApp,
    type PeerUi,
    type RendererModules,
} from './peerApp';
import type { VuMeterDef } from '../../../shared/dsl/vuMeterTypes';
import type { VideoStripDef } from '../../../shared/video/videoMix';
import {
    videoMain,
    videoTrack,
} from '../../../shared/video/__tests__/stripState';
import { RunningPatchStub } from './runningPatchStub';

/** The peer whose renderer code is running, for code reading `window.electronAPI` at call time. */
const current = new AsyncLocalStorage<Peer>();
Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    get: () => current.getStore()?.api,
});

/** Polls `predicate` every few milliseconds until it holds. */
export async function waitFor(
    predicate: () => boolean,
    what: string,
    timeoutMs = 1_000,
): Promise<void> {
    const start = performance.now();
    while (!predicate()) {
        if (performance.now() - start > timeoutMs) {
            throw new Error(`Timed out waiting for ${what}`);
        }
        await new Promise((r) => setTimeout(r, 2));
    }
}

type SessionEditingApi = Pick<
    ElectronAPI['session'],
    | 'cancelAssetSync'
    | 'closeSharedEditor'
    | 'createUntitled'
    | 'declineClose'
    | 'openSharedEditor'
    | 'promoteUntitled'
    | 'requestEditorClose'
    | 'setControlLock'
>;

/** One app window: its renderer modules, editor, IPC and main-process `SessionManager`. */
export class Peer {
    readonly surface = new EditorSurface();
    readonly ui = {} as PeerUi;
    readonly playbacks: SessionPlaybackCommand[] = [];
    /** The patch this peer runs and its engine. */
    readonly engine = new RunningPatchStub();
    /** What this peer's user was told, failures included. */
    readonly notices: string[] = [];
    /** The session path of every Yjs update main sent this renderer. */
    readonly yjsUpdates: string[] = [];
    manager!: SessionManager;
    modules!: RendererModules;
    mixer!: InstanceType<RendererModules['MixerController']>;
    private root: Root | null = null;
    private readonly toMain = new MessageQueue();
    private readonly toRenderer = new MessageQueue();
    /** Main's handlers of the session's editing channels, by channel. */
    private readonly editing = new Map<string, (...args: never[]) => unknown>();
    private readonly events = {
        controlApply: new RendererEvent<SessionControlApplyEvent>(),
        cursor: new RendererEvent<never>(),
        fileSaved: new RendererEvent<never>(),
        notice: new RendererEvent<SessionNotice>(),
        pathDeleted: new RendererEvent<SessionPathDeletedEvent>(),
        pathRenamed: new RendererEvent<SessionPathRenamedEvent>(),
        playback: new RendererEvent<SessionPlaybackCommand>(),
        state: new RendererEvent<SessionSnapshot>(),
        yjsUpdate: new RendererEvent<{
            filePath: string;
            update: Uint8Array;
        }>(),
    };

    constructor(
        readonly name: string,
        private readonly cacheRoot: string,
        readonly hostWorkspace: string | null,
    ) {}

    /** Run `fn` as this peer's renderer code. */
    run<T>(fn: () => T): T {
        return current.run(this, fn);
    }

    /** Main to renderer: deliver `payload` on `event` in a later task. */
    private send<T>(event: RendererEvent<T>, payload: T): void {
        this.toRenderer.post(() => this.run(() => event.fire(payload)));
    }

    /** Renderer to main: handle `fn` in a later task and reply in another. */
    private invoke<T>(fn: () => T | Promise<T>): Promise<Awaited<T>> {
        return new Promise((resolve, reject) => {
            this.toMain.post(() => {
                void Promise.resolve()
                    .then(fn)
                    .then(
                        (value) =>
                            this.toRenderer.post(() =>
                                resolve(structuredClone(value) as Awaited<T>),
                            ),
                        (err: unknown) =>
                            this.toRenderer.post(() => reject(err)),
                    );
            });
        });
    }

    /** The session's editing methods: `openSharedEditor` invokes
     *  `SESSION_OPEN_SHARED_EDITOR`. */
    private editingApi(): SessionEditingApi {
        return Object.fromEntries(
            Object.keys(SESSION_EDITING_CHANNELS).map((channel) => [
                channel
                    .slice('SESSION_'.length)
                    .toLowerCase()
                    .replace(/_(.)/g, (_match, letter) => letter.toUpperCase()),
                (...args: never[]) =>
                    this.invoke(() => this.editing.get(channel)!(...args)),
            ]),
        ) as unknown as SessionEditingApi;
    }

    readonly api = {
        filesystem: {
            deleteFile: async () => {},
            onFileChanged: () => () => {},
            readFile: (absPath: string) =>
                this.invoke(() => fsp.readFile(absPath, 'utf8')),
            renameFile: async () => {},
            showSaveDialog: async (): Promise<string | null> => null,
            watchOpenFiles: async () => {},
            writeFile: (absPath: string, content: string) =>
                this.invoke(async () => {
                    if (this.manager.getSnapshot().role === null) {
                        await fsp.writeFile(absPath, content, 'utf8');
                    } else {
                        await this.manager.saveFile(
                            path.relative(this.hostWorkspace!, absPath),
                        );
                    }
                    return { success: true };
                }),
        },
        history: {
            buffersReopened: async () => {},
            untitledClosed: async () => {},
        },
        languageServer: { patchClosed: async () => {} },
        session: {
            ...this.editingApi(),
            applyYjsUpdate: (rel: string, update: Uint8Array, kind: EditKind) =>
                this.invoke(() =>
                    this.manager.applyLocalYjsUpdate(rel, update, kind),
                ),
            approveJoin: (id: string) =>
                this.invoke(() => this.manager.approveJoinRequest(id)),
            closeFile: (rel: string) =>
                this.invoke(() => this.manager.closeFile(rel)),
            commitControl: (intent: never) =>
                this.invoke(() => this.manager.commitControlIntent(intent)),
            getDocState: (rel: string) =>
                this.invoke(() => this.manager.getDocState(rel)),
            getState: () => this.invoke(() => this.manager.getSnapshot()),
            host: (options: never) =>
                this.invoke(() => this.manager.hostSession(options)),
            join: (options: never) =>
                this.invoke(() => this.manager.joinSession(options)),
            leave: () => this.invoke(() => this.manager.leaveSession()),
            onControlApply: this.events.controlApply.subscribe,
            onCursor: this.events.cursor.subscribe,
            onFileSaved: this.events.fileSaved.subscribe,
            onNotice: this.events.notice.subscribe,
            onPathDeleted: this.events.pathDeleted.subscribe,
            onPathRenamed: this.events.pathRenamed.subscribe,
            onPlayback: this.events.playback.subscribe,
            onState: this.events.state.subscribe,
            onYjsUpdate: this.events.yjsUpdate.subscribe,
            openFile: (rel: string) =>
                this.invoke(() => this.manager.openFile(rel)),
            playbackRun: (rel: string, trigger: never) =>
                this.invoke(() =>
                    this.manager.requestPlaybackRun(rel, trigger),
                ),
            playbackStop: () =>
                this.invoke(() => this.manager.requestPlaybackStop()),
            sendLiveControl: (event: never) =>
                this.invoke(() => this.manager.sendLiveControl(event)),
            updateCursor: (cursor: never) =>
                this.invoke(() => this.manager.updateLocalCursor(cursor)),
        },
        synthesizer: {
            getModuleParams: async () => ({}),
            setMixerMuteSolo: (
                _sourceId: string | null,
                ...click: Parameters<RunningPatchStub['setMixerMuteSolo']>
            ) => this.engine.setMixerMuteSolo(...click),
            setModuleParam: (
                _sourceId: string | null,
                ...edit: Parameters<RunningPatchStub['setModuleParam']>
            ) => this.engine.setModuleParam(...edit),
            setVideoStrip: (
                _sourceId: string | null,
                ...edit: Parameters<RunningPatchStub['setVideoStrip']>
            ) => this.engine.setVideoStrip(...edit),
            stop: async () => {},
        },
    };

    async start(): Promise<void> {
        this.manager = new SessionManager({
            ...makeBridge(),
            cacheRoot: this.cacheRoot,
            getCodeStyle: () => CODE_STYLE,
            getHostWorkspaceRoot: () => this.hostWorkspace,
            listWorkspaceTree: async (root) => readWorkspaceTree(root).entries,
            onClockConfig: () => {},
            onControlApply: (e) => this.send(this.events.controlApply, e),
            onFileSaved: () => {},
            onNotice: (notice) => this.send(this.events.notice, notice),
            onPathDeleted: (e) => this.send(this.events.pathDeleted, e),
            onPathRenamed: (e) => this.send(this.events.pathRenamed, e),
            onPlaybackCommand: (cmd) => this.send(this.events.playback, cmd),
            onStateChange: (s) => this.send(this.events.state, s),
            onYjsUpdate: (e) => {
                this.yjsUpdates.push(e.filePath);
                this.send(this.events.yjsUpdate, e);
            },
            readFileForEditor: (absPath) => fsp.readFile(absPath, 'utf8'),
            writeFileFromEditor: (absPath, content) =>
                fsp.writeFile(absPath, content, 'utf8'),
        });
        registerSessionEditingHandlers(
            (channel, handler) => this.editing.set(channel, handler as never),
            this.manager,
        );
        vi.resetModules();
        vi.doMock('../../electronAPI', () => ({ default: this.api }));
        this.modules = await this.run(loadRendererModules);
        vi.doUnmock('../../electronAPI');
        this.mixer = new this.modules.MixerController({
            setMixerMuteSolo: this.engine.setMixerMuteSolo,
            setModuleParam: this.engine.setModuleParam,
            setVideoStrip: this.engine.setVideoStrip,
        });
        this.mixer.edits.attachEditor(this.surface.editor);
        window.localStorage.clear();
        this.run(() => {
            this.root = createRoot(document.createElement('div'));
            this.root.render(createElement(PeerApp, { peer: this }));
        });
    }

    /** The text of the editor model open on session path `rel`. */
    text(rel: string): string | null {
        const abs = this.absPath(rel);
        return abs === null
            ? null
            : (this.surface.models
                  .get(URI.parse(fileUri(abs)).toString())
                  ?.text() ?? null);
    }

    /** The editor model open on session path `rel`. */
    model(rel: string): TextModel {
        const abs = this.absPath(rel);
        const m =
            abs === null
                ? undefined
                : this.surface.models.get(URI.parse(fileUri(abs)).toString());
        if (!m) {
            throw new Error(`${this.name} has no model for ${rel}`);
        }
        return m;
    }

    absPath(rel: string): string | null {
        return this.run(() => this.modules.bridge.fromSessionBufferPath(rel));
    }

    snapshot(): SessionSnapshot {
        return this.modules.bridge.getSessionBridgeState().snapshot;
    }

    /** Run the patch of session path `rel`, playing these controls. */
    runControls(
        rel: string,
        sliders: Parameters<RunningPatchStub['show']>[1],
        buttons: Parameters<RunningPatchStub['show']>[2],
    ): void {
        const abs = this.absPath(rel);
        if (abs === null) {
            throw new Error(`${this.name} has no path for ${rel}`);
        }
        this.engine.show(abs, sliders, buttons);
    }

    /** Show the mixer track `key` of the patch in session path `rel`. */
    showMixerTrack(rel: string, key: string): void {
        const track = {
            baseChannel: 0,
            channels: 2,
            gain: { locked: false, moduleId: `${key}-gain`, value: 5 },
            isBus: false,
            key,
            label: key,
            main: false,
            moduleId: `${key}-vu`,
            mute: false,
            muteModuleId: `${key}-mute`,
            pan: { locked: false, moduleId: `${key}-pan`, value: 0 },
            portName: 'output',
            sends: [],
            solo: false,
        } as unknown as VuMeterDef;
        this.showStrips(rel, [track], []);
    }

    /** Show the video track `key` of the patch in session path `rel`, and the
     *  Main of its video. */
    showVideoTrack(rel: string, key: string, picture = 0): void {
        const sourceLocation = { column: 1, line: 1, offset: 0 };
        this.showStrips(
            rel,
            [],
            [videoTrack(key, { picture, sourceLocation }), videoMain(1)],
        );
    }

    /** Show these strips for the patch in session path `rel`. */
    showStrips(
        rel: string,
        outputs: VuMeterDef[],
        videoStrips: VideoStripDef[],
    ): void {
        this.mixer.edits.setCodeStyle(CODE_STYLE);
        this.mixer.commit({
            anchors: null,
            bufferPath: this.absPath(rel),
            outputs,
            sourceId: `${this.name}-source`,
            videoStrips,
        });
    }

    async dispose(): Promise<void> {
        this.run(() => this.root?.unmount());
        this.root = null;
        await this.manager?.leaveSession();
    }
}

/** A host with `files` in its workspace and a guest, both started but not yet in a session. */
export async function createPeers(
    files: Record<string, string>,
): Promise<{ host: Peer; guest: Peer; dispose: () => Promise<void> }> {
    const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'sl-two-peers-'));
    const workspace = path.join(tmp, 'ws');
    await fsp.mkdir(workspace);
    for (const [rel, content] of Object.entries(files)) {
        await fsp.writeFile(path.join(workspace, rel), content, 'utf8');
    }
    const host = new Peer('host', path.join(tmp, 'host-cache'), workspace);
    const guest = new Peer('guest', path.join(tmp, 'guest-cache'), null);
    await host.start();
    await guest.start();
    return {
        dispose: async () => {
            await guest.dispose();
            await host.dispose();
            await fsp.rm(tmp, { force: true, recursive: true });
        },
        guest,
        host,
    };
}
