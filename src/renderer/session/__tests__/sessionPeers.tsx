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
    SessionCursorEvent,
    SessionPathRenamedEvent,
    SessionPlaybackCommand,
    SessionSnapshot,
} from '../../../shared/sessionTypes';
import { SessionManager } from '../../../main/session/sessionManager';
import { makeBridge } from '../../../main/session/__tests__/sessionPeerDocs';
import { readWorkspaceTree } from '../../../main/workspaceTree';
import { formatPath } from '../../components/monaco/monacoHelpers';
import { EditorSurface, type TextModel } from './editorSurface';
import { MessageQueue, RendererEvent } from './inMemoryIpc';
import {
    CODE_STYLE,
    loadRendererModules,
    PeerApp,
    type PeerUi,
    type RendererModules,
} from './peerApp';
import type { VuMeterDef } from '../../../shared/dsl/vuMeterTypes';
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

/** Long enough for any message in flight to cross both IPC hops and the swarm. */
export const settle = () => new Promise((r) => setTimeout(r, 20));

/** One app window: its renderer modules, editor, IPC and main-process `SessionManager`. */
export class Peer {
    surface!: EditorSurface;
    readonly ui = {} as PeerUi;
    /** Where this peer's control panel is shown. */
    readonly panel = document.createElement('div');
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
    private readonly events = {
        controlApply: new RendererEvent<SessionControlApplyEvent>(),
        cursor: new RendererEvent<SessionCursorEvent>(),
        fileSaved: new RendererEvent<never>(),
        pathDeleted: new RendererEvent<never>(),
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

    readonly api = {
        filesystem: {
            deleteFile: async () => {},
            onFileChanged: () => () => {},
            readFile: (absPath: string) =>
                this.invoke(() => fsp.readFile(absPath, 'utf8')),
            renameFile: async () => {},
            showSaveDialog: async () => null,
            watchOpenFiles: async () => {},
            writeFile: async () => {},
        },
        languageServer: { patchClosed: async () => {} },
        session: {
            applyYjsUpdate: (rel: string, update: Uint8Array) =>
                this.invoke(() =>
                    this.manager.applyLocalYjsUpdate(rel, update),
                ),
            approveJoin: (id: string) =>
                this.invoke(() => this.manager.approveJoinRequest(id)),
            closeFile: (rel: string) =>
                this.invoke(() => this.manager.closeFile(rel)),
            closeSharedEditor: (rel: string) =>
                this.invoke(() => this.manager.closeSharedEditor(rel)),
            commitControl: (intent: never) =>
                this.invoke(() => this.manager.commitControlIntent(intent)),
            getDocState: (rel: string) =>
                this.invoke(() => this.manager.getDocState(rel)),
            getState: () => this.invoke(() => this.manager.syncWindow()),
            host: (options: never) =>
                this.invoke(() => this.manager.hostSession(options)),
            join: (options: never) =>
                this.invoke(() => this.manager.joinSession(options)),
            leave: () => this.invoke(() => this.manager.leaveSession()),
            onControlApply: this.events.controlApply.subscribe,
            onCursor: this.events.cursor.subscribe,
            onFileSaved: this.events.fileSaved.subscribe,
            onPathDeleted: this.events.pathDeleted.subscribe,
            onPathRenamed: this.events.pathRenamed.subscribe,
            onPlayback: this.events.playback.subscribe,
            onState: this.events.state.subscribe,
            onYjsUpdate: this.events.yjsUpdate.subscribe,
            openFile: (rel: string) =>
                this.invoke(() => this.manager.openFile(rel)),
            openSharedEditor: (rel: string) =>
                this.invoke(() => this.manager.openSharedEditor(rel)),
            playbackRun: (rel: string, trigger: never) =>
                this.invoke(() =>
                    this.manager.requestPlaybackRun(rel, trigger),
                ),
            playbackStop: () =>
                this.invoke(() => this.manager.requestPlaybackStop()),
            sendLiveControl: (event: never) =>
                this.invoke(() => this.manager.sendLiveControl(event)),
            setControlLock: (rel: string, id: string, locked: boolean) =>
                this.invoke(() => this.manager.setControlLock(rel, id, locked)),
            updateCursor: (cursor: never) =>
                this.invoke(() => this.manager.updateLocalCursor(cursor)),
        },
        synthesizer: {
            getModuleParams: async () => ({}),
            setMixerMuteSolo: this.engine.setMixerMuteSolo,
            setModuleParam: this.engine.setModuleParam,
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
            onCursor: (e) => this.send(this.events.cursor, e),
            onFileSaved: () => {},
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
        await this.loadWindow();
    }

    /** Load the window: once as the app starts, and again as it reloads. */
    async loadWindow(): Promise<void> {
        this.closeWindow();
        this.surface = new EditorSurface();
        vi.resetModules();
        vi.doMock('../../electronAPI', () => ({ default: this.api }));
        this.modules = await this.run(loadRendererModules);
        vi.doUnmock('../../electronAPI');
        this.mixer = new this.modules.MixerController({
            setMixerMuteSolo: this.api.synthesizer.setMixerMuteSolo,
            setModuleParam: this.api.synthesizer.setModuleParam,
        });
        this.mixer.edits.attachEditor(this.surface.editor);
        window.localStorage.clear();
        this.run(() => {
            this.root = createRoot(this.panel);
            this.root.render(createElement(PeerApp, { peer: this }));
        });
    }

    /** The text of the editor model open on session path `rel`. */
    text(rel: string): string | null {
        const abs = this.absPath(rel);
        return abs === null
            ? null
            : (this.surface.models
                  .get(URI.parse(formatPath(abs)).toString())
                  ?.text() ?? null);
    }

    /** The editor model open on session path `rel`. */
    model(rel: string): TextModel {
        const abs = this.absPath(rel);
        const m =
            abs === null
                ? undefined
                : this.surface.models.get(
                      URI.parse(formatPath(abs)).toString(),
                  );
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
        this.mixer.edits.setCodeStyle(CODE_STYLE);
        this.mixer.commit(
            [track],
            null,
            `${this.name}-source`,
            null,
            this.absPath(rel),
        );
    }

    private closeWindow(): void {
        this.run(() => this.root?.unmount());
        this.root = null;
        this.surface?.dispose();
    }

    async dispose(): Promise<void> {
        this.closeWindow();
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
