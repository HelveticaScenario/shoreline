import { useEffect, useEffectEvent, useLayoutEffect, useState } from 'react';
import type { editor } from 'monaco-editor';
import './App.css';
import { codeStyleFromPrettier } from '@shoreline/lang';
import { AppSidebar } from './app/AppSidebar';
import { getBufferId } from './app/buffers';
import { useAppCommands } from './app/hooks/useAppCommands';
import { useAppSession } from './app/hooks/useAppSession';
import { useAuditionActions } from './audition/useAuditionActions';
import { useControlActions, useControlViews } from './app/hooks/useControls';
import { useEditorBuffers } from './app/hooks/useEditorBuffers';
import { type EngineFrame, useEngineFrames } from './app/hooks/useEngineFrames';
import { useFileActions } from './app/hooks/useFileActions';
import { useLatestCode } from './app/hooks/useLatestCode';
import {
    usePanelControllers,
    usePanelControllerSync,
} from './app/hooks/usePanelControllers';
import { usePatchErrors } from './app/hooks/usePatchErrors';
import { usePatchRunner } from './app/hooks/usePatchRunner';
import { usePerformanceWindow } from './app/hooks/usePerformanceWindow';
import { useRecording } from './app/hooks/useRecording';
import { useTestApi } from './app/hooks/useTestApi';
import { useWorkspace } from './app/hooks/useWorkspace';
import { ScopeCanvases } from './app/scopeCanvases';
import { PerformancePreview } from './app/video/PerformancePreview';
import { VideoBackdrop } from './app/video/VideoBackdrop';
import { AppUpdates } from './components/AppUpdates';
import { TraceTool } from './components/traceTool/TraceTool';
import { AudioControls } from './components/AudioControls';
import { AudioDeviceBanner } from './components/AudioDeviceBanner';
import { AudioPanicDialog } from './components/AudioPanicDialog';
import { BottomBar } from './components/BottomBar';
import { BottomPanel } from './components/BottomPanel';
import { CommandPalette } from './components/CommandPalette';
import { EngineHealth } from './components/EngineHealth';
import { ErrorDisplay } from './components/ErrorDisplay';
import { LanguageStatusPill } from './components/LanguageStatusPill';
import { ModuleProfile } from './components/ModuleProfile';
import { MonacoPatchEditor as PatchEditor } from './components/MonacoPatchEditor';
import { SaveConflicts } from './components/SaveConflicts';
import { SessionAssetSyncBanner } from './components/SessionAssetSyncBanner';
import { TransportDisplay } from './components/TransportDisplay';
import { HistoryPreview } from './history/HistoryPreview';
import { useKeyboardMidi } from './keyboardMidi/useKeyboardMidi';
import { VuMeterPanel } from './components/VuMeterPanel';
import { resolvePrettierOptions } from '../shared/dsl/prettierOptions';
import electronAPI from './electronAPI';
import { useBottomPanel } from './hooks/useBottomPanel';
import { useEditableConfig } from './hooks/useEditableConfig';
import { useKeybindingsFile } from './keybindings/useKeybindingsFile';
import { useKeymap } from './keybindings/useKeymap';
import { useReservedCtrlEnter } from './keybindings/useReservedCtrlEnter';
import { useMixerJump } from './mixer/useMixerJump';
import { useSettings } from './settings/SettingsContext';
import { SongCuePreview } from './song/SongCuePreview';
import { useSong } from './song/useSong';

function App() {
    const { codeBackdropOpacity, performanceScale, prettierConfig } =
        useSettings();
    const prettierOptions = resolvePrettierOptions(prettierConfig);
    const codeStyle = codeStyleFromPrettier(prettierOptions);

    const [editorInstance, setEditorInstance] =
        useState<editor.IStandaloneCodeEditor | null>(null);
    const controllers = usePanelControllers();
    const { eqController, keyframesController, mixer } = controllers;
    const [scopeCanvases] = useState(() => new ScopeCanvases());
    const [isEngineHealthOpen, setIsEngineHealthOpen] = useState(false);
    const [isModuleProfileOpen, setIsModuleProfileOpen] = useState(false);
    const [isPaletteOpen, setIsPaletteOpen] = useState(false);

    const [appConfig, changeAppConfig, appConfigLoaded] =
        useEditableConfig(true);
    const bottomPanel = useBottomPanel(
        appConfig,
        changeAppConfig,
        appConfigLoaded,
    );
    const isMixerVisible = bottomPanel.tab === 'mixer';

    const errors = usePatchErrors();
    const workspace = useWorkspace();
    const keybindingsFile = useKeybindingsFile();
    const files = useEditorBuffers({
        onFileSaved: keybindingsFile.onFileSaved,
        quotes: prettierOptions.quotes,
        refreshFileTree: workspace.refreshFileTree,
        workspaceRoot: workspace.root,
    });
    const { buffers, activeBufferId, patchCode } = files;
    // The active tab's id. Unlike `activeBufferId`, a file's mutable path,
    // it survives rename and save.
    const activeSourceId =
        buffers.find((b) => getBufferId(b) === activeBufferId)?.id ??
        activeBufferId;
    const fileActions = useFileActions({
        chooseWorkspace: workspace.choose,
        ensureKeybindingsFile: keybindingsFile.ensureFile,
        files,
        showError: errors.show,
    });

    const song = useSong({
        activeBufferId,
        buffers,
        fileTree: workspace.fileTree,
        openFile: fileActions.open,
        patchCode,
        patchEditor: editorInstance,
        workspaceRoot: workspace.root,
    });
    const { getCode, handleEditorChange } = useLatestCode(
        patchCode,
        files.handlePatchChange,
    );
    const patch = usePatchRunner({
        activeBufferId,
        activeSourceId,
        buffers,
        eqController,
        errors,
        getCode,
        keyframesController,
        mixer,
    });
    useAuditionActions({ activeBufferId, buffers, runner: patch });
    const { isClockRunning, patchUi } = patch;
    const appSession = useAppSession({
        activeBufferId,
        buffers,
        codeStyle,
        controllers,
        errors,
        fileActions,
        files,
        patch,
        workspaceRoot: workspace.root,
    });
    const { inSession, session } = appSession;
    // `FS_SELECT_WORKSPACE` leaves any active session only after the user
    // actually chooses a new folder, so cancelling Cmd+O keeps the session alive.
    const switchWorkspace = async () => {
        await fileActions.switchWorkspace();
    };

    useLayoutEffect(() => {
        scopeCanvases.setViews(patchUi.scopeViews);
    }, [scopeCanvases, patchUi.scopeViews]);
    const recording = useRecording();

    const controls = useControlViews(activeSourceId, patchCode, patchUi);
    const controlViews = song.ownControls(controls.views);
    const revealInPerformance = usePerformanceWindow({
        activeBufferId,
        bindBuffer: controls.bindBuffer,
        buffers,
        buttonDefs: patchUi.buttonDefs,
        editorInstance,
        runningSourceId: patchUi.sourceId,
        visibleControls: controlViews,
    });
    const controlActions = useControlActions({
        codeStyle,
        editorInstance,
        onUse: revealInPerformance,
        setButtonValue: patch.setButtonValue,
        setSliderValue: patch.setSliderValue,
        views: controlViews,
    });

    usePanelControllerSync(
        controllers,
        editorInstance,
        codeStyle,
        isClockRunning,
    );

    const jumpToTrack = useMixerJump({
        buffers,
        jumpTo: controlActions.jumpTo,
        mixer,
        showBuffer: files.setActiveBufferId,
        visibleBufferId: activeSourceId,
    });

    useEngineFrames({
        onFrame: ({ scopes, meters, moduleStates, transport }: EngineFrame) => {
            eqController.onScopeFrames(scopes, performance.now());
            scopeCanvases.draw(scopes);
            scopeCanvases.drawPianorolls(transport, moduleStates);
            mixer.meters.drawFrames(meters);
            patch.settleQueuedUpdate(transport);
        },
        pollMeters: isMixerVisible,
        // Only poll module states while a mounted signal or traced roll reads them.
        pollModuleStates: () => scopeCanvases.hasMountedRecordedPianoroll(),
        running: isClockRunning,
    });

    // An output device change that stopped playback leaves the editor in
    // the same state as Stop.
    const onDeviceNotice = useEffectEvent(
        (notice: { stopped: boolean; recordingStopped: boolean }) => {
            if (notice.stopped) {
                void patch.stopLocal();
            }
            if (notice.recordingStopped) {
                recording.markStopped();
            }
        },
    );
    useEffect(
        () => electronAPI.audio.onDeviceNotice((n) => onDeviceNotice(n)),
        [],
    );

    useAppCommands({
        closeActiveBuffer: () => {
            if (activeBufferId) {
                void files.closeBuffer(activeBufferId);
            }
        },
        newFile: files.createUntitledFile,
        openEngineHealth: () => setIsEngineHealthOpen(true),
        openKeybindings: () => void fileActions.openKeybindings(),
        openModuleProfile: () => setIsModuleProfileOpen(true),
        openWorkspace: () => void switchWorkspace(),
        save: () => void fileActions.save(),
        showCommandPalette: () => setIsPaletteOpen(true),
        stop: () => void patch.stop(),
        submit: (trigger) => void patch.submit(trigger),
        toggleRecording: recording.toggle,
    });
    // Before the keymap, so the keys it plays never reach a binding.
    useKeyboardMidi();
    useKeymap(keybindingsFile.revision);
    useReservedCtrlEnter();
    useTestApi({
        eqController,
        keyframesController,
        getLastResult: patch.getLastResult,
        isClockRunning,
        mixer,
        openEngineHealth: () => setIsEngineHealthOpen(true),
        openModuleProfile: () => setIsModuleProfileOpen(true),
        setMixerVisible: (visible) =>
            bottomPanel.show(visible ? 'mixer' : null),
        submit: () => patch.submit(),
    });

    return (
        <div className="app">
            <header className="app-header">
                <TransportDisplay
                    linkDisabled={inSession}
                    onToggleLink={appSession.toggleLink}
                />
                <AudioControls
                    isRunning={isClockRunning}
                    isSyncingAssets={Boolean(session.snapshot.assetSync)}
                    isRecording={recording.isRecording}
                    onStop={patch.stop}
                    onStartRecording={recording.start}
                    onStopRecording={recording.stop}
                    onUpdatePatch={() => patch.submit('NextBar')}
                />
            </header>

            <SessionAssetSyncBanner
                onCancel={() => void electronAPI.session.cancelAssetSync()}
            />
            <ErrorDisplay
                error={errors.error}
                errors={errors.validationErrors}
                onDismiss={errors.clear}
            />
            <EngineHealth
                isOpen={isEngineHealthOpen}
                onClose={() => setIsEngineHealthOpen(false)}
            />
            <ModuleProfile
                isOpen={isModuleProfileOpen}
                onClose={() => setIsModuleProfileOpen(false)}
            />
            <AudioPanicDialog />
            <AudioDeviceBanner playing={isClockRunning} />
            <LanguageStatusPill />
            <CommandPalette
                open={isPaletteOpen}
                onOpenChange={setIsPaletteOpen}
                editor={editorInstance}
            />

            <main className="app-main">
                <div className="app-workspace">
                    {!workspace.root ? (
                        <div className="empty-state">
                            <button
                                className="open-folder-button"
                                onClick={() => void switchWorkspace()}
                            >
                                Open Folder
                            </button>
                        </div>
                    ) : (
                        <div className="editor-row">
                            <div className="editor-panel">
                                {song.button}
                                <VideoBackdrop
                                    codeBackdropOpacity={codeBackdropOpacity}
                                    performanceScale={performanceScale}
                                />
                                <PatchEditor
                                    value={patchCode}
                                    runningBufferId={patch.runningBufferId}
                                    currentFile={activeBufferId}
                                    viewStates={files.viewStates}
                                    openFiles={[
                                        ...buffers.map(getBufferId),
                                        ...song.openPaths,
                                    ]}
                                    onChange={handleEditorChange}
                                    onEditorChange={setEditorInstance}
                                    scopeViews={patchUi.scopeViews}
                                    scopeDecorations={patchUi.scopeDecorations}
                                    videoPreviewDecorations={
                                        patchUi.videoPreviews.decorations
                                    }
                                    videoPreviewZones={
                                        patchUi.videoPreviews.zones
                                    }
                                    onRegisterScopeCanvas={
                                        scopeCanvases.register
                                    }
                                    onUnregisterScopeCanvas={
                                        scopeCanvases.unregister
                                    }
                                    onRemoteBufferContent={
                                        files.applyRemoteContent
                                    }
                                />
                                <PerformancePreview />
                                <HistoryPreview
                                    liveEditor={editorInstance}
                                    buffers={buffers}
                                />
                                <SongCuePreview liveEditor={editorInstance} />
                            </div>
                            {song.pane}
                        </div>
                    )}
                    <BottomPanel
                        state={bottomPanel}
                        mixer={
                            <VuMeterPanel mixer={mixer} onJump={jumpToTrack} />
                        }
                    />
                </div>
                <AppSidebar
                    activeBufferId={activeBufferId}
                    config={appConfig}
                    configLoaded={appConfigLoaded}
                    controlActions={controlActions}
                    controls={controls}
                    controlViews={controlViews}
                    docs={bottomPanel.docs}
                    files={files}
                    onConfigChange={changeAppConfig}
                    onOpenFile={song.openFile}
                    onRenameCommit={fileActions.commitRename}
                    onSyncUpdate={() =>
                        void patch.submit(
                            undefined,
                            patch.runningBufferId ?? activeBufferId,
                        )
                    }
                    patchCode={patchCode}
                    runningBufferId={patch.runningBufferId}
                    session={appSession}
                    workspace={workspace}
                />
            </main>
            <BottomBar
                tab={bottomPanel.tab}
                onToggle={bottomPanel.toggle}
                docsLocation={bottomPanel.docs.location}
            />
            <SaveConflicts files={files} showError={errors.show} />
            <AppUpdates />
            {/* Keyed by the workspace: a switch closes the dialog, whose save
                path is relative to the workspace. */}
            <TraceTool key={workspace.root} />
        </div>
    );
}

export default App;
