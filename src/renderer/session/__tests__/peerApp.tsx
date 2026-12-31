/** The parts of the app a session runs through, mounted once per peer. */
import {
    useEffect,
    useLayoutEffect,
    useSyncExternalStore,
    type ReactElement,
} from 'react';
import { URI } from '@codingame/monaco-vscode-api/vscode/vs/base/common/uri';
import { codeStyleFromPrettier } from '@shoreline/lang';
import { resolvePrettierOptions } from '../../../shared/dsl/prettierOptions';
import { fileUri } from './editorSurface';
import type { Peer } from './sessionPeers';

export const CODE_STYLE = codeStyleFromPrettier(resolvePrettierOptions());

/** The renderer modules a peer runs, loaded fresh so their singletons are its own. */
export async function loadRendererModules() {
    const [
        bridge,
        controlDrag,
        editorSync,
        session,
        editorBuffers,
        controls,
        patchRunner,
        mixer,
        remoteApply,
        notices,
    ] = await Promise.all([
        import('../sessionBridge'),
        import('../sessionControlDrag'),
        import('../useSessionEditorSync'),
        import('../useSession'),
        import('../../app/hooks/useEditorBuffers'),
        import('../../app/hooks/useControls'),
        import('../../app/hooks/usePatchRunner'),
        import('../../mixer/MixerController'),
        import('../../app/remoteControlApply'),
        import('../sessionNotices'),
    ]);
    return {
        applyRemoteControl: remoteApply.applyRemoteControl,
        bridge,
        controlDrag,
        MixerController: mixer.MixerController,
        noticeMessage: notices.noticeMessage,
        useControlActions: controls.useControlActions,
        useControlViews: controls.useControlViews,
        useEditorBuffers: editorBuffers.useEditorBuffers,
        usePatchRunner: patchRunner.usePatchRunner,
        useSession: session.useSession,
        useSessionEditorSync: editorSync.useSessionEditorSync,
    };
}

export type RendererModules = Awaited<ReturnType<typeof loadRendererModules>>;

/** What a peer's app shows, refreshed on every render. */
export interface PeerUi {
    files: ReturnType<RendererModules['useEditorBuffers']>;
    session: ReturnType<RendererModules['useSession']>;
    runner: ReturnType<RendererModules['usePatchRunner']>;
    controls: ReturnType<RendererModules['useControlViews']>;
    actions: ReturnType<RendererModules['useControlActions']>;
}

const NO_ERRORS = {
    clear: () => {},
    error: null,
    fail: () => {},
    show: () => {},
    showFailure: () => {},
    validationErrors: null,
};
const NO_PANEL = {
    applyRemoteParams: () => {},
    commit: () => {},
    flushCode: () => {},
    stage: () => [],
};

/** The parts of `App` and `MonacoPatchEditor` a session runs through. */
export function PeerApp({ peer }: { peer: Peer }): ReactElement | null {
    const m = peer.modules;
    // A guest's workspace is the session's mirror of the host's.
    const workspaceRoot =
        peer.hostWorkspace ??
        m.bridge.getSessionBridgeState().snapshot.workspaceRoot;
    const tell = (message: string) => peer.notices.push(message);
    const files = m.useEditorBuffers({
        quotes: 'single',
        refreshFileTree: async () => {},
        showError: tell,
        showNotice: tell,
        workspaceRoot,
    });
    const openFiles = files.buffers.map((b) =>
        b.kind === 'file' ? b.filePath : b.id,
    );
    const active = files.activeBufferId ?? null;
    const code = useSyncExternalStore(
        peer.surface.subscribeText,
        peer.surface.shownText,
    );

    // The model follows the tab shown, as the Editor's `path` prop does.
    useLayoutEffect(() => {
        peer.surface.keepOnly(
            new Set(openFiles.map((f) => URI.parse(fileUri(f)).toString())),
        );
        peer.surface.show(active && fileUri(active), files.patchCode);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [active, openFiles.join('\n')]);

    const runner = m.usePatchRunner({
        activeBufferId: files.activeBufferId,
        activeSourceId: undefined,
        buffers: files.buffers,
        eqController: NO_PANEL as never,
        errors: NO_ERRORS as never,
        getCode: () => code,
        keyframesController: NO_PANEL as never,
        mixer: peer.mixer,
    });
    const running =
        useSyncExternalStore(peer.engine.subscribe, peer.engine.getSnapshot) ??
        runner.patchUi;
    const session = m.useSession({
        activeBufferId: files.activeBufferId,
        buffers: files.buffers,
        running: runner.running,
        onGuestSessionEnter: files.enterGuestSession,
        onGuestSessionLeave: files.leaveGuestSession,
        onNotice: (notice) => tell(m.noticeMessage(notice)),
        onRemoteBufferClosed: files.closeRemoteBuffer,
        onRemoteControlApply: (event) =>
            m.applyRemoteControl(event, {
                codeStyle: CODE_STYLE,
                eq: NO_PANEL,
                keyframes: NO_PANEL,
                mixer: peer.mixer,
                patchUi: running,
                setButtonValue: peer.engine.setButtonValue,
                setModuleParam: peer.engine.setModuleParam as never,
                setSliderValue: peer.engine.setSliderValue,
                shownBufferId: running.sourceId ?? active,
            }),
        onRemoteFileOpened: files.openRemoteFile,
        onRemoteFileSaved: () => {},
        onRemotePathDeleted: files.applyRemotePathDeleted,
        onRemotePathRenamed: files.applyRemotePathRenamed,
        onRemotePlayback: (command) => {
            peer.playbacks.push(command);
        },
        onRemoteUntitledOpened: files.openRemoteUntitled,
        workspaceRoot,
    });
    m.useSessionEditorSync({
        editor: peer.surface.editor,
        monaco: peer.surface.monaco,
        onModelSynced: () => {},
        onRemoteBufferContent: files.applyRemoteContent,
        openFiles,
    });
    const controls = m.useControlViews(active ?? '', code, running);
    const actions = m.useControlActions({
        codeStyle: CODE_STYLE,
        controlAnchors: null,
        editorInstance: peer.surface.editor,
        onUse: () => {},
        setButtonValue: peer.engine.setButtonValue,
        setSliderValue: peer.engine.setSliderValue,
        views: controls.views,
    });
    useEffect(() => {
        Object.assign(peer.ui, { actions, controls, files, runner, session });
    });
    return null;
}
