import {
    useEffect,
    useEffectEvent,
    useLayoutEffect,
    useRef,
    useState,
} from 'react';
import type { editor } from 'monaco-editor';
import './App.css';
import { codeStyleFromPrettier } from '@shoreline/lang';
import { findBuffer } from './app/bufferList';
import { formatBufferLabel, getBufferId, isUntitledId } from './app/buffers';
import { useAppCommands } from './app/hooks/useAppCommands';
import { useControlActions, useControlViews } from './app/hooks/useControls';
import { useEditorBuffers } from './app/hooks/useEditorBuffers';
import { type EngineFrame, useEngineFrames } from './app/hooks/useEngineFrames';
import { useFileActions } from './app/hooks/useFileActions';
import { useLatestCode } from './app/hooks/useLatestCode';
import { usePatchErrors } from './app/hooks/usePatchErrors';
import { usePatchPickup } from './app/hooks/usePatchPickup';
import { usePatchRunner } from './app/hooks/usePatchRunner';
import { usePerformanceWindow } from './app/hooks/usePerformanceWindow';
import { useRecording } from './app/hooks/useRecording';
import { useTapTempo } from './app/hooks/useTapTempo';
import { useTestApi } from './app/hooks/useTestApi';
import { useWorkspace } from './app/hooks/useWorkspace';
import type { RunBuffer } from './app/runBuffers';
import { ScopeCanvases } from './app/scopeCanvases';
import { applyRemoteControl } from './app/remoteControlApply';
import { updateTransport } from './app/transportStore';
import { PerformancePreview } from './app/video/PerformancePreview';
import { VideoBackdrop } from './app/video/VideoBackdrop';
import { AppUpdates } from './components/AppUpdates';
import { TraceTool } from './components/traceTool/TraceTool';
import { AudioControls } from './components/AudioControls';
import { RunActivityStatus } from './components/RunActivityStatus';
import { AudioDeviceBanner } from './components/AudioDeviceBanner';
import { AudioPanicDialog } from './components/AudioPanicDialog';
import { BottomBar } from './components/BottomBar';
import { BottomPanel } from './components/BottomPanel';
import { CommandPalette } from './components/CommandPalette';
import { ControlPanel } from './components/ControlPanel';
import { EngineHealth } from './components/EngineHealth';
import { ErrorDisplay } from './components/ErrorDisplay';
import { FileExplorer } from './components/FileExplorer';
import { LanguageStatusPill } from './components/LanguageStatusPill';
import { ModuleProfile } from './components/ModuleProfile';
import { MonacoPatchEditor as PatchEditor } from './components/MonacoPatchEditor';
import { PerformancePanel } from './components/PerformancePanel';
import { SaveConflicts } from './components/SaveConflicts';
import { SessionAssetSyncBanner } from './components/SessionAssetSyncBanner';
import { SessionCloseRequests } from './components/SessionCloseRequests';
import { SessionReconnectBanner } from './components/SessionReconnectBanner';
import { SessionControls } from './components/SessionControls';
import { Sidebar } from './components/Sidebar';
import { StatusNotice, type Notice } from './components/StatusNotice';
import { TransportDisplay } from './components/TransportDisplay';
import { HistoryPanel } from './history/HistoryPanel';
import { HistoryPreview } from './history/HistoryPreview';
import { historyTargetOf } from './history/historyTarget';
import { StarNotice } from './history/StarNotice';
import { starPatch } from './history/starPatch';
import { useKeyboardMidi } from './keyboardMidi/useKeyboardMidi';
import { VideoMixerPanel } from './components/VideoMixerPanel';
import { VuMeterPanel } from './components/VuMeterPanel';
import { Button } from './components/ui';
import { resolvePrettierOptions } from '../shared/dsl/prettierOptions';
import electronAPI from './electronAPI';
import { EqPanelController } from './eq/eqPanelController';
import { KeyframesPanelController } from './keyframes/keyframesPanelController';
import { PreviewBlocks } from './performance/previewBlocks';
import { ScopeBlocks } from './performance/scopeBlocks';
import { useBottomPanel } from './hooks/useBottomPanel';
import { useKeybindingsFile } from './keybindings/useKeybindingsFile';
import { useKeymap } from './keybindings/useKeymap';
import { useReservedCtrlEnter } from './keybindings/useReservedCtrlEnter';
import { MixerController } from './mixer/MixerController';
import { fetchModuleStates } from './app/moduleStates';
import {
    setPlayingModuleParam,
    setPlayingMuteSolo,
    setPlayingVideoStrip,
} from './app/playingModuleParam';
import { useMixerJump } from './mixer/useMixerJump';
import {
    fromSessionBufferPath,
    isInMultiplayerSession,
    isManagedByHost,
    toSessionBufferPath,
} from './session/sessionBridge';
import { noticeMessage } from './session/sessionNotices';
import { useSession } from './session/useSession';
import { changeConfig, useConfig } from './queries/config';
import { useSettings } from './settings/useSettings';
import type { EditorBuffer } from './types/editor';

const createEqController = () =>
    new EqPanelController({
        getModuleStates: fetchModuleStates,
        getModuleParams: electronAPI.synthesizer.getModuleParams,
        getSampleRate: () => electronAPI.synthesizer.getSampleRate(),
        setModuleParam: electronAPI.synthesizer.setModuleParam,
    });

const createKeyframesController = () =>
    new KeyframesPanelController({
        getModuleStates: fetchModuleStates,
        getModuleParams: electronAPI.synthesizer.getModuleParams,
        setModuleParam: electronAPI.synthesizer.setModuleParam,
    });

const createMixer = () =>
    new MixerController({
        setMixerMuteSolo: setPlayingMuteSolo,
        setModuleParam: setPlayingModuleParam,
        setVideoStrip: setPlayingVideoStrip,
    });

const toggleLink = (enabled: boolean) => {
    void electronAPI.synthesizer.enableLink(enabled);
    // The transport is only polled while playing, so show the change now.
    updateTransport((prev) => ({
        ...prev,
        linkEnabled: enabled,
        linkPeers: enabled ? prev.linkPeers : 0,
    }));
};

function App() {
    const { codeBackdropOpacity, performanceScale, prettierConfig } =
        useSettings();
    const prettierOptions = resolvePrettierOptions(prettierConfig);
    const codeStyle = codeStyleFromPrettier(prettierOptions);

    const [editorInstance, setEditorInstance] =
        useState<editor.IStandaloneCodeEditor | null>(null);
    /** Inline EQ panels of the running patch. */
    const [eqController] = useState(createEqController);
    /** Inline keyframe editors of the running patch. */
    const [keyframesController] = useState(createKeyframesController);
    const [mixer] = useState(createMixer);
    const [scopeCanvases] = useState(() => new ScopeCanvases());
    const [scopeBlocks] = useState(() => new ScopeBlocks(scopeCanvases));
    const [previewBlocks] = useState(() => new PreviewBlocks());
    /** What the performance window shows under the code. */
    const [blockSources] = useState(() => [
        scopeBlocks,
        previewBlocks,
        eqController,
        keyframesController,
    ]);
    const [isEngineHealthOpen, setIsEngineHealthOpen] = useState(false);
    const [isModuleProfileOpen, setIsModuleProfileOpen] = useState(false);
    const [isPaletteOpen, setIsPaletteOpen] = useState(false);

    const { config, loaded: configLoaded } = useConfig();
    const bottomPanel = useBottomPanel(config, changeConfig, configLoaded);
    const isMixerVisible = bottomPanel.tab === 'mixer';

    const errors = usePatchErrors();
    const [statusNotice, setStatusNotice] = useState<Notice | null>(null);
    const showNotice = (message: string) => setStatusNotice({ message });
    const workspace = useWorkspace();
    const keybindingsFile = useKeybindingsFile();
    const files = useEditorBuffers({
        onFileSaved: keybindingsFile.onFileSaved,
        quotes: prettierOptions.quotes,
        showError: errors.show,
        showNotice,
        refreshFileTree: workspace.refreshFileTree,
        workspaceRoot: workspace.root,
    });
    const { buffers, activeBufferId, patchCode } = files;
    // The active tab's id. Unlike `activeBufferId`, a file's mutable path,
    // it survives rename and save.
    const activeSourceId =
        buffers.find((b) => getBufferId(b) === activeBufferId)?.id ??
        activeBufferId;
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
    const { isClockRunning, patchUi } = patch;
    const fileActions = useFileActions({
        chooseWorkspace: workspace.choose,
        ensureKeybindingsFile: keybindingsFile.ensureFile,
        files,
        onPathRenamed: patch.renameRunningBuffer,
        showError: errors.show,
        showNotice: (message) => setStatusNotice({ message }),
    });
    const playbackGenRef = useRef(0);
    const applyRemotePlaybackLatest = useEffectEvent(
        (command: Parameters<typeof patch.applySessionPlayback>[0]) => {
            patch.applySessionPlayback(command);
        },
    );
    const session = useSession({
        activeBufferId,
        buffers,
        running: patch.running,
        onError: errors.show,
        onGuestSessionEnter: () => {
            playbackGenRef.current += 1;
            files.enterGuestSession();
        },
        onGuestSessionLeave: () => {
            playbackGenRef.current += 1;
            files.leaveGuestSession();
            void patch.leaveGuestSession();
        },
        onNotice: (notice) => showNotice(noticeMessage(notice)),
        onRemoteBufferClosed: (bufferId) => {
            files.closeRemoteBuffer(bufferId);
        },
        onRemoteFileOpened: (absPath, content, savedContent, activate) => {
            files.openRemoteFile(absPath, content, savedContent, activate);
        },
        onRemoteUntitledOpened: files.openRemoteUntitled,
        onRemoteControlApply: (event) =>
            applyRemoteControl(event, {
                codeStyle,
                eq: eqController,
                keyframes: keyframesController,
                mixer,
                patchUi,
                setButtonValue: patch.setButtonValue,
                setModuleParam: setPlayingModuleParam,
                setSliderValue: patch.setSliderValue,
                shownBufferId: patch.shownBufferId,
            }),
        onRemoteFileSaved: (absPath, content) => {
            files.markRemoteFileSaved(absPath, content);
        },
        onRemotePathDeleted: (absPath) => {
            files.applyRemotePathDeleted(absPath);
        },
        onRemotePathRenamed: (oldAbsPath, newAbsPath) => {
            patch.renameRunningBuffer(oldAbsPath, newAbsPath);
            files.applyRemotePathRenamed(oldAbsPath, newAbsPath);
        },
        onRemotePlayback: (command) => {
            const gen = ++playbackGenRef.current;
            if (command.kind === 'run') {
                const needsOpen =
                    !activeBufferId ||
                    toSessionBufferPath(activeBufferId) === null;
                if (needsOpen) {
                    const openPromise = session
                        .openSessionPath(command.bufferPath)
                        .catch(() => {});
                    void openPromise.finally(() => {
                        if (
                            playbackGenRef.current === gen &&
                            isInMultiplayerSession()
                        ) {
                            applyRemotePlaybackLatest(command);
                        }
                    });
                    return;
                }
            }
            patch.applySessionPlayback(command);
        },
        workspaceRoot: workspace.root,
    });
    const openRunBuffer = async ({ bufferId, sourceId }: RunBuffer) => {
        const sessionPath = toSessionBufferPath(bufferId);
        if (isInMultiplayerSession() && sessionPath) {
            await session.openSessionPath(sessionPath);
        } else if (findBuffer(buffers, bufferId)) {
            files.setActiveBufferId(bufferId);
        } else if (!isUntitledId(bufferId)) {
            await files.openAbsoluteFile(bufferId);
        }
        files.adoptBufferId(bufferId, sourceId);
    };
    usePatchPickup({
        activeBufferId,
        editorInstance,
        isReady: workspace.isLoaded && session.isLoaded,
        openBuffer: openRunBuffer,
        pickUp: patch.pickUp,
    });
    const joinSession = async (options: Parameters<typeof session.join>[0]) => {
        if (!(await fileActions.settleDirtyFiles())) {
            return null;
        }
        return session.join(options);
    };
    const inSession = session.snapshot.status !== 'disconnected';
    const isGuest =
        session.snapshot.status === 'connected' &&
        session.snapshot.role === 'guest';
    // `FS_SELECT_WORKSPACE` leaves any active session only after the user
    // actually chooses a new folder, so cancelling Cmd+O keeps the session alive.
    const switchWorkspace = async () => {
        await fileActions.switchWorkspace();
    };
    useEffect(() => {
        if (!inSession) {
            return;
        }
        void electronAPI.synthesizer.enableLink(false);
        updateTransport((prev) =>
            prev.linkEnabled || prev.linkPeers > 0 || prev.linkPendingStart
                ? {
                      ...prev,
                      linkEnabled: false,
                      linkPeers: 0,
                      linkPendingStart: false,
                  }
                : prev,
        );
    }, [inSession]);

    useLayoutEffect(() => {
        scopeBlocks.setViews(patchUi.scopeViews, patchUi.scopeDecorations);
    }, [scopeBlocks, patchUi.scopeViews, patchUi.scopeDecorations]);
    useLayoutEffect(() => {
        previewBlocks.setPreviews(patchUi.videoPreviews);
    }, [previewBlocks, patchUi.videoPreviews]);
    const recording = useRecording();
    const tapTempo = useTapTempo({
        activeBufferId,
        editorInstance,
        showError: errors.show,
    });

    const controls = useControlViews(activeSourceId, patchCode, patchUi);
    const revealInPerformance = usePerformanceWindow({
        activeBufferId,
        bindBuffer: controls.bindBuffer,
        blockSources,
        buffers,
        buttonDefs: patchUi.buttonDefs,
        editorInstance,
        runningSourceId: patchUi.sourceId,
        visibleControls: controls.views,
    });
    const controlActions = useControlActions({
        codeStyle,
        controlAnchors: patch.patchUi.controlAnchors,
        editorInstance,
        onUse: revealInPerformance,
        setButtonValue: patch.setButtonValue,
        setSliderValue: patch.setSliderValue,
        views: controls.views,
    });

    useEffect(() => {
        eqController.attachEditor(editorInstance);
        keyframesController.attachEditor(editorInstance);
        mixer.edits.attachEditor(editorInstance);
    }, [eqController, keyframesController, mixer, editorInstance]);
    useEffect(() => {
        eqController.setCodeStyle(codeStyle);
        keyframesController.setCodeStyle(codeStyle);
        mixer.edits.setCodeStyle(codeStyle);
    }, [eqController, keyframesController, mixer, codeStyle]);
    useEffect(() => {
        keyframesController.setPlaying(isClockRunning);
        if (!isClockRunning) {
            eqController.onStopped();
            mixer.meters.silence();
        }
    }, [eqController, keyframesController, mixer, isClockRunning]);
    useEffect(() => () => eqController.dispose(), [eqController]);
    useEffect(() => () => keyframesController.dispose(), [keyframesController]);

    const jumpToTrack = useMixerJump({
        buffers,
        jumpTo: controlActions.jumpTo,
        mixer,
        showBuffer: files.setActiveBufferId,
        visibleBufferId: activeBufferId,
    });
    const mixerPanelProps = {
        mixer,
        onHistory: controlActions.runHistory,
        onJump: jumpToTrack,
    };

    useEngineFrames({
        onFrame: ({ scopes, meters, moduleStates, transport }: EngineFrame) => {
            eqController.onScopeFrames(scopes, performance.now());
            scopeCanvases.draw(scopes);
            scopeCanvases.drawPianorolls(transport, moduleStates);
            mixer.meters.drawFrames(meters);
            patch.settleQueuedUpdate(transport);
        },
        pollMeters: isMixerVisible,
        // Only poll module states while a signal or traced roll on screen reads them.
        pollModuleStates: () => scopeCanvases.hasShownRecordedPianoroll(),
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

    /** Runs `settle` on the buffer open on a session path. */
    const onSessionBuffer =
        (settle: (bufferId: string) => unknown) => (path: string) => {
            const bufferId = fromSessionBufferPath(path);
            if (bufferId) {
                void settle(bufferId);
            }
        };

    const canSave = !isManagedByHost(activeBufferId, session.snapshot);
    useAppCommands(canSave, {
        cancelQueuedUpdate: () => void patch.cancelQueued(),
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
        star: () => {
            if (activeBufferId) {
                void starPatch(activeBufferId, getCode());
            }
        },
        stop: () => void patch.stop(),
        submit: (trigger) => void patch.submit(trigger),
        tapTempo,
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

    const fileName = (buffer: EditorBuffer) =>
        formatBufferLabel(buffer).split(/[/\\]/).at(-1)!;

    return (
        <div className="app">
            <header className="app-header">
                <RunActivityStatus />
                <StarNotice />
                <TransportDisplay
                    linkDisabled={inSession}
                    onToggleLink={(enabled) => {
                        if (!inSession) {
                            toggleLink(enabled);
                        }
                    }}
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

            <SessionReconnectBanner onLeave={() => void session.leave()} />
            <SessionAssetSyncBanner
                onCancel={() => void electronAPI.session.cancelAssetSync()}
            />
            <ErrorDisplay
                action={errors.action}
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
            <StatusNotice
                notice={statusNotice}
                onExpire={() => setStatusNotice(null)}
            />
            <CommandPalette
                open={isPaletteOpen}
                onOpenChange={setIsPaletteOpen}
                editor={editorInstance}
            />

            <main className="app-main">
                <div className="app-workspace">
                    {!workspace.root ? (
                        <div className="empty-state">
                            <Button
                                variant="primary-soft"
                                onClick={() => void switchWorkspace()}
                            >
                                Open Folder
                            </Button>
                        </div>
                    ) : (
                        <div className="editor-panel">
                            <VideoBackdrop
                                codeBackdropOpacity={codeBackdropOpacity}
                                performanceScale={performanceScale}
                            />
                            <PatchEditor
                                value={patchCode}
                                highlightedBufferId={patch.highlightedBufferId}
                                stepLocations={patchUi.stepLocations}
                                currentFile={activeBufferId}
                                viewStates={files.viewStates}
                                openFiles={buffers.map(getBufferId)}
                                bufferMoves={files.moves}
                                onChange={handleEditorChange}
                                onEditorChange={setEditorInstance}
                                scopeViews={patchUi.scopeViews}
                                scopeDecorations={patchUi.scopeDecorations}
                                videoPreviewDecorations={
                                    patchUi.videoPreviews.decorations
                                }
                                videoPreviewZones={patchUi.videoPreviews.zones}
                                onRegisterScopeCanvas={scopeCanvases.register}
                                onUnregisterScopeCanvas={
                                    scopeCanvases.unregister
                                }
                                onRemoteBufferContent={files.applyRemoteContent}
                            />
                            <PerformancePreview />
                            <HistoryPreview
                                liveEditor={editorInstance}
                                shared={session.snapshot.peers.some(
                                    ({ id }) => id !== session.snapshot.selfId,
                                )}
                                guest={isGuest}
                            />
                        </div>
                    )}
                    <BottomPanel
                        state={bottomPanel}
                        mixer={<VuMeterPanel {...mixerPanelProps} />}
                        videoMixer={<VideoMixerPanel {...mixerPanelProps} />}
                    />
                </div>
                <Sidebar
                    docs={bottomPanel.docs}
                    config={config}
                    onConfigChange={changeConfig}
                    configLoaded={configLoaded}
                    sessionPeerCount={
                        session.snapshot.status === 'connected'
                            ? session.snapshot.peers.length
                            : 0
                    }
                    sessionPendingCount={
                        session.snapshot.status === 'connected'
                            ? (session.snapshot.pendingJoinRequests?.length ??
                              0)
                            : 0
                    }
                    sessionContent={
                        <SessionControls
                            snapshot={session.snapshot}
                            hasWorkspace={workspace.root !== null}
                            onHost={session.host}
                            onJoin={joinSession}
                            onLeave={session.leave}
                            onUpdateName={session.updateName}
                            onApproveJoin={session.approveJoin}
                            onDenyJoin={session.denyJoin}
                        />
                    }
                    explorerContent={
                        <FileExplorer
                            workspaceRoot={workspace.root}
                            fileTree={workspace.fileTree}
                            buffers={buffers}
                            activeBufferId={activeBufferId}
                            runningBufferId={patch.runningBufferId}
                            renaming={files.renaming}
                            renamed={files.renamed}
                            formatLabel={fileName}
                            onSelectBuffer={files.setActiveBufferId}
                            onOpenFile={fileActions.open}
                            onCreateFile={files.createUntitledFile}
                            onCloseBuffer={files.closeBuffer}
                            onRefreshTree={workspace.refreshFileTree}
                            onRenameCommit={fileActions.commitRename}
                            onRenameCancel={files.cancelRename}
                            onKeepBuffer={files.keepBuffer}
                            onMoveEntry={fileActions.move}
                            canMove={!isGuest}
                        />
                    }
                    historyContent={
                        <HistoryPanel
                            target={historyTargetOf(buffers, activeBufferId)}
                            guest={isGuest}
                        />
                    }
                    performContent={<PerformancePanel />}
                    controlContent={
                        <ControlPanel
                            sliders={controls.views.sliders}
                            buttons={controls.views.buttons}
                            groups={controls.groups}
                            sessionBufferPath={toSessionBufferPath(
                                activeBufferId,
                            )}
                            onGroupToggle={controlActions.toggleGroup}
                            onHistory={controlActions.runHistory}
                            onSliderChange={controlActions.changeSlider}
                            onSliderLockChange={controlActions.setSliderLock}
                            onButtonChange={controlActions.changeButton}
                            onJump={controlActions.jumpTo}
                        />
                    }
                />
            </main>
            <BottomBar
                tab={bottomPanel.tab}
                onToggle={bottomPanel.toggle}
                docsLocation={bottomPanel.docs.location}
            />
            <div className="ui-toast-stack">
                <SaveConflicts files={files} showError={errors.show} />
                <SessionCloseRequests
                    requests={session.snapshot.closeRequests ?? []}
                    onSave={onSessionBuffer(files.saveAndClose)}
                    onDiscard={onSessionBuffer(files.discardAndClose)}
                    onDecline={(path) =>
                        void electronAPI.session.declineClose(path)
                    }
                />
            </div>
            <AppUpdates />
            {/* Keyed by the workspace: a switch closes the dialog, whose save
                path is relative to the workspace. */}
            <TraceTool key={workspace.root} />
        </div>
    );
}

export default App;
