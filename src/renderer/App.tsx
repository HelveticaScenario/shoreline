import {
    useEffect,
    useEffectEvent,
    useLayoutEffect,
    useRef,
    useState,
} from 'react';
import type { editor } from 'monaco-editor';
import './App.css';
import {
    codeStyleFromPrettier,
    controlKey,
    dialectForPath,
} from '@shoreline/lang';
import { formatBufferLabel, getBufferId } from './app/buffers';
import { useAppCommands } from './app/hooks/useAppCommands';
import { useControlActions, useControlViews } from './app/hooks/useControls';
import { useEditorBuffers } from './app/hooks/useEditorBuffers';
import { type EngineFrame, useEngineFrames } from './app/hooks/useEngineFrames';
import { useFileActions } from './app/hooks/useFileActions';
import { useLatestCode } from './app/hooks/useLatestCode';
import { usePatchErrors } from './app/hooks/usePatchErrors';
import { usePatchRunner } from './app/hooks/usePatchRunner';
import { usePerformanceWindow } from './app/hooks/usePerformanceWindow';
import { useRecording } from './app/hooks/useRecording';
import { useTestApi } from './app/hooks/useTestApi';
import { useWorkspace } from './app/hooks/useWorkspace';
import { ScopeCanvases } from './app/scopeCanvases';
import { syncCommittedControlEvent } from './app/slotRunState';
import { updateTransport } from './app/transportStore';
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
import { SessionControls } from './components/SessionControls';
import { Sidebar } from './components/Sidebar';
import { TransportDisplay } from './components/TransportDisplay';
import { useKeyboardMidi } from './keyboardMidi/useKeyboardMidi';
import { VuMeterPanel } from './components/VuMeterPanel';
import { GATE_HIGH_VOLTAGE } from '../shared/dsl/buttonTypes';
import { computeSemanticControlCommit } from '../shared/controlCommit';
import { controlApplyEventToIntent } from '../shared/liveControlSlotSync';
import { resolvePrettierOptions } from '../shared/dsl/prettierOptions';
import { setSmoothValue, setValue } from '../shared/paramOps';
import electronAPI from './electronAPI';
import { EqPanelController } from './eq/eqPanelController';
import { KeyframesPanelController } from './keyframes/keyframesPanelController';
import { useBottomPanel } from './hooks/useBottomPanel';
import { useEditableConfig } from './hooks/useEditableConfig';
import { useKeybindingsFile } from './keybindings/useKeybindingsFile';
import { useKeymap } from './keybindings/useKeymap';
import { useReservedCtrlEnter } from './keybindings/useReservedCtrlEnter';
import { MixerController } from './mixer/MixerController';
import { fetchModuleStates } from './app/moduleStates';
import { useMixerJump } from './mixer/useMixerJump';
import {
    fromUntitledSessionPath,
    isSessionUntitledPath,
} from '../shared/sessionPaths';
import {
    applySessionCodePreview,
    fromSessionBufferPath,
    getSessionModelText,
    isInMultiplayerSession,
    resolveSessionRelPos,
    toSessionBufferPath,
} from './session/sessionBridge';
import { useSession } from './session/useSession';
import { useSettings } from './settings/SettingsContext';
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
        setModuleParam: electronAPI.synthesizer.setModuleParam,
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
    const playbackGenRef = useRef(0);
    const applyRemotePlaybackLatest = useEffectEvent(
        (command: Parameters<typeof patch.applySessionPlayback>[0]) => {
            patch.applySessionPlayback(command);
        },
    );
    const session = useSession({
        activeBufferId,
        buffers,
        onError: errors.show,
        onGuestSessionEnter: () => {
            playbackGenRef.current += 1;
            files.enterGuestSession();
        },
        onGuestSessionLeave: () => {
            playbackGenRef.current += 1;
            files.leaveGuestSession();
            void patch.stopLocal();
        },
        onRemoteBufferClosed: (bufferId) => {
            files.closeRemoteBuffer(bufferId);
        },
        onRemoteFileOpened: (absPath, content, savedContent, activate) => {
            files.openRemoteFile(absPath, content, savedContent, activate);
        },
        onRemoteUntitledOpened: (id, content, activate) => {
            files.openRemoteUntitled(id, content, activate);
        },
        onRemoteControlApply: (event) => {
            if (toSessionBufferPath(patch.shownBufferId) !== event.bufferPath) {
                return;
            }
            const applyRemoteCodePreview = () => {
                const isLive =
                    (event.kind === 'slider' ||
                        event.kind === 'mixer' ||
                        event.kind === 'inlinePanel') &&
                    event.live === true;
                if (isLive) {
                    const intent = controlApplyEventToIntent(event);
                    const source = intent
                        ? getSessionModelText(event.bufferPath)
                        : null;
                    if (intent && source !== null) {
                        const resolvedAnchor =
                            (intent.kind === 'eq' ||
                                intent.kind === 'keyframes') &&
                            intent.anchorRelPos
                                ? (resolveSessionRelPos(
                                      event.bufferPath,
                                      intent.anchorRelPos,
                                  ) ?? intent.anchorOffset)
                                : undefined;
                        const computed = computeSemanticControlCommit(
                            source,
                            intent,
                            { resolvedAnchor, style: codeStyle },
                        );
                        if (
                            computed.result.applied &&
                            computed.edits &&
                            computed.edits.length > 0
                        ) {
                            applySessionCodePreview(
                                event.bufferPath,
                                computed.edits,
                            );
                        }
                    }
                }
                syncCommittedControlEvent(
                    patch.shownBufferId,
                    event,
                    codeStyle,
                );
            };
            if (event.kind === 'slider') {
                const targetKey = controlKey({
                    group: event.group,
                    label: event.label,
                });
                const def = patchUi.sliderDefs.find(
                    (s) => controlKey(s) === targetKey,
                );
                if (!def) {
                    return;
                }
                const clamped = Math.min(
                    def.max,
                    Math.max(def.min, event.value),
                );
                // Continuous volts ('number') and 'hz' sliders ramp over 80 ms
                // during live remote streaming (exceeding the ~33 ms send
                // interval + network jitter) so audio glides smoothly without
                // stair-stepping, while discrete 'note' sliders stay crisp.
                const rampSeconds =
                    def.unit === 'number' || def.unit === 'hz'
                        ? event.live
                            ? 0.08
                            : 0.03
                        : undefined;
                void electronAPI.synthesizer.setModuleParam(
                    def.moduleId,
                    '_smoothControl',
                    setSmoothValue(clamped, rampSeconds),
                );
                patch.setSliderValue(def.moduleId, clamped);
                applyRemoteCodePreview();
                return;
            }
            if (event.kind === 'button') {
                const targetKey = controlKey({
                    group: event.group,
                    label: event.label,
                });
                const def = patchUi.buttonDefs.find(
                    (b) => controlKey(b) === targetKey,
                );
                if (!def) {
                    return;
                }
                void electronAPI.synthesizer.setModuleParam(
                    def.moduleId,
                    '$signal',
                    setValue(event.pressed ? GATE_HIGH_VOLTAGE : 0),
                );
                patch.setButtonValue(def.moduleId, event.pressed);
                applyRemoteCodePreview();
                return;
            }
            if (event.kind === 'mixer') {
                mixer.applyRemote(
                    event.trackKey,
                    event.action,
                    event.live === true,
                );
                applyRemoteCodePreview();
                return;
            }
            if (event.kind === 'inlinePanel') {
                if (event.panelKind === 'eq') {
                    eqController.applyRemoteParams(
                        event.panelIndex,
                        event.params,
                    );
                } else {
                    keyframesController.applyRemoteParams(
                        event.panelIndex,
                        event.params,
                    );
                }
                applyRemoteCodePreview();
            }
        },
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
                const absPath = fromSessionBufferPath(command.bufferPath);
                const needsOpen =
                    !activeBufferId ||
                    toSessionBufferPath(activeBufferId) === null;
                if (needsOpen) {
                    const openPromise = electronAPI.session
                        .openFile(command.bufferPath)
                        .then((loaded) => {
                            if (isSessionUntitledPath(command.bufferPath)) {
                                const id = fromUntitledSessionPath(
                                    command.bufferPath,
                                );
                                if (id) {
                                    files.openRemoteUntitled(
                                        id,
                                        loaded.content,
                                        true,
                                    );
                                }
                            } else if (absPath) {
                                files.openRemoteFile(
                                    absPath,
                                    loaded.content,
                                    loaded.savedContent,
                                    true,
                                );
                            }
                        })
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
    const joinSession = async (options: Parameters<typeof session.join>[0]) => {
        if (!(await fileActions.settleDirtyFiles())) {
            return null;
        }
        return session.join(options);
    };
    const inSession = session.snapshot.status !== 'disconnected';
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
        scopeCanvases.setViews(patchUi.scopeViews);
    }, [scopeCanvases, patchUi.scopeViews]);
    const recording = useRecording();

    const controls = useControlViews(
        activeSourceId,
        patchCode,
        patchUi,
        dialectForPath(activeBufferId),
    );
    const revealInPerformance = usePerformanceWindow({
        activeBufferId,
        bindBuffer: controls.bindBuffer,
        buffers,
        buttonDefs: patchUi.buttonDefs,
        editorInstance,
        runningSourceId: patchUi.sourceId,
        visibleControls: controls.views,
    });
    const controlActions = useControlActions({
        codeStyle,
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

    const fileName = (buffer: EditorBuffer) =>
        formatBufferLabel(buffer).split(/[/\\]/).at(-1)!;

    return (
        <div className="app">
            <header className="app-header">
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
                        <div className="editor-panel">
                            <VideoBackdrop
                                codeBackdropOpacity={codeBackdropOpacity}
                                performanceScale={performanceScale}
                            />
                            <PatchEditor
                                value={patchCode}
                                runningBufferId={patch.runningBufferId}
                                currentFile={activeBufferId}
                                viewStates={files.viewStates}
                                openFiles={buffers.map(getBufferId)}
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
                        </div>
                    )}
                    <BottomPanel
                        state={bottomPanel}
                        mixer={
                            <VuMeterPanel mixer={mixer} onJump={jumpToTrack} />
                        }
                    />
                </div>
                <Sidebar
                    docs={bottomPanel.docs}
                    config={appConfig}
                    onConfigChange={changeAppConfig}
                    configLoaded={appConfigLoaded}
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
                            diverged={session.diverged}
                            hasWorkspace={workspace.root !== null}
                            activeBufferId={activeBufferId}
                            activeCode={patchCode}
                            onHost={session.host}
                            onJoin={joinSession}
                            onLeave={session.leave}
                            onUpdateName={session.updateName}
                            onApproveJoin={session.approveJoin}
                            onDenyJoin={session.denyJoin}
                            onSyncUpdate={() =>
                                void patch.submit(
                                    undefined,
                                    patch.runningBufferId ?? activeBufferId,
                                )
                            }
                        />
                    }
                    explorerContent={
                        <FileExplorer
                            workspaceRoot={workspace.root}
                            fileTree={workspace.fileTree}
                            buffers={buffers}
                            activeBufferId={activeBufferId}
                            runningBufferId={patch.runningBufferId}
                            renamingPath={files.renamingPath}
                            formatLabel={fileName}
                            onSelectBuffer={files.setActiveBufferId}
                            onOpenFile={fileActions.open}
                            onCreateFile={files.createUntitledFile}
                            onCloseBuffer={files.closeBuffer}
                            onRefreshTree={workspace.refreshFileTree}
                            onRenameCommit={fileActions.commitRename}
                            onRenameCancel={() => files.setRenamingPath(null)}
                            onKeepBuffer={files.keepBuffer}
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
            <SaveConflicts files={files} showError={errors.show} />
            <AppUpdates />
            {/* Keyed by the workspace: a switch closes the dialog, whose save
                path is relative to the workspace. */}
            <TraceTool key={workspace.root} />
        </div>
    );
}

export default App;
