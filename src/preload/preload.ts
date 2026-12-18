// See the Electron documentation for details on how to use preload scripts:
// https://www.electronjs.org/docs/latest/tutorial/process-model#preload-scripts
import { contextBridge, ipcRenderer } from 'electron/renderer';
import {
    AppConfig,
    ContextMenuAction,
    ContextMenuOptions,
    DSLExecuteResult,
    DslExecuteRequest,
    IPCHandlers,
    IPCRequest,
    IPCResponse,
    IPC_CHANNELS,
    KeybindingOverride,
    LANGUAGE_SERVER_CONNECT_CHANNEL,
    LANGUAGE_SERVER_PORT_MESSAGE,
    MENU_CHANNELS,
    MainLogEntry,
    Promisify,
    SyphonToggleResult,
    UpdateAvailableInfo,
} from '../shared/ipcTypes';
import type { LanguageStatus } from '../shared/languageTooling';
import type {
    AudioDeviceNotice,
    FileChange,
    QueuedTrigger,
} from '../shared/ipcTypes';
import type {
    VideoCvValue,
    VideoPull,
    VideoRestart,
    VideoShaderUpdate,
    VideoUniformUpdate,
} from '../shared/video/videoGraph';
import type {
    ControlCommitResult,
    HostSessionOptions,
    JoinSessionOptions,
    PlaybackRunScope,
    RemoteCursorState,
    SemanticControlIntent,
    SessionControlApplyEvent,
    SessionCursorEvent,
    SessionPathDeletedEvent,
    SessionPathRenamedEvent,
    SessionPlaybackCommand,
    SessionSnapshot,
    SessionYjsUpdateEvent,
    SlotClaimResult,
} from '../shared/sessionTypes';

/**
 * Type-safe wrapper for IPC invoke calls
 */
function invokeIPC<T extends keyof typeof IPC_CHANNELS>(
    channel: T,
    ...args: IPCRequest<(typeof IPC_CHANNELS)[T]>
): IPCResponse<(typeof IPC_CHANNELS)[T]> {
    // @ts-expect-error - TypeScript is having trouble inferring the return type here
    return ipcRenderer.invoke(IPC_CHANNELS[channel], ...args);
}

/**
 * The public API exposed to the renderer process.
 * All methods are type-safe and match the @modular/core interface.
 */

export interface ElectronAPI {
    // Platform info (synchronous, available immediately)
    platform: NodeJS.Platform;

    // Schema operations
    getSchemas: Promisify<IPCHandlers[typeof IPC_CHANNELS.GET_SCHEMAS]>;

    // DSL operations
    executeDSL: (request: DslExecuteRequest) => Promise<DSLExecuteResult>;
    languageServer: {
        /** Connects the renderer's language client to `shoreline-lsp`. Its
         *  message port arrives as a window message carrying `id`, since
         *  ports cannot cross the context bridge. */
        connect: (id: string) => void;
        patchClosed: Promisify<
            IPCHandlers[typeof IPC_CHANNELS.LANGUAGE_PATCH_CLOSED]
        >;
        /** Starts the server or its type checker after either stopped. */
        retry: Promisify<IPCHandlers[typeof IPC_CHANNELS.LANGUAGE_RETRY]>;
        /** Calls back with every status, starting with the latest so far. */
        onStatus: (callback: (status: LanguageStatus) => void) => () => void;
    };

    // Synthesizer operations
    synthesizer: {
        getSampleRate: Promisify<
            IPCHandlers[typeof IPC_CHANNELS.SYNTH_GET_SAMPLE_RATE]
        >;
        getChannels: Promisify<
            IPCHandlers[typeof IPC_CHANNELS.SYNTH_GET_CHANNELS]
        >;
        getScopes: Promisify<IPCHandlers[typeof IPC_CHANNELS.SYNTH_GET_SCOPES]>;
        updateScope: Promisify<
            IPCHandlers[typeof IPC_CHANNELS.SYNTH_UPDATE_SCOPE]
        >;
        autoScaleScope: Promisify<
            IPCHandlers[typeof IPC_CHANNELS.SYNTH_AUTO_SCALE_SCOPE]
        >;
        getVuMeters: Promisify<
            IPCHandlers[typeof IPC_CHANNELS.SYNTH_GET_VU_METERS]
        >;
        getModuleStates: Promisify<
            IPCHandlers[typeof IPC_CHANNELS.SYNTH_GET_MODULE_STATES]
        >;
        getModuleParams: Promisify<
            IPCHandlers[typeof IPC_CHANNELS.SYNTH_GET_MODULE_PARAMS]
        >;
        startRecording: Promisify<
            IPCHandlers[typeof IPC_CHANNELS.SYNTH_START_RECORDING]
        >;
        stopRecording: Promisify<
            IPCHandlers[typeof IPC_CHANNELS.SYNTH_STOP_RECORDING]
        >;
        isRecording: Promisify<
            IPCHandlers[typeof IPC_CHANNELS.SYNTH_IS_RECORDING]
        >;
        getHealth: Promisify<IPCHandlers[typeof IPC_CHANNELS.SYNTH_GET_HEALTH]>;
        getModuleProfile: Promisify<
            IPCHandlers[typeof IPC_CHANNELS.SYNTH_GET_MODULE_PROFILE]
        >;
        setModuleProfilingEnabled: Promisify<
            IPCHandlers[typeof IPC_CHANNELS.SYNTH_SET_MODULE_PROFILING_ENABLED]
        >;
        setModuleProfilingSampleRate: Promisify<
            IPCHandlers[typeof IPC_CHANNELS.SYNTH_SET_MODULE_PROFILING_SAMPLE_RATE]
        >;
        stop: Promisify<IPCHandlers[typeof IPC_CHANNELS.SYNTH_STOP]>;
        cancelQueuedUpdate: Promisify<
            IPCHandlers[typeof IPC_CHANNELS.SYNTH_CANCEL_QUEUED_UPDATE]
        >;
        isStopped: Promisify<IPCHandlers[typeof IPC_CHANNELS.SYNTH_IS_STOPPED]>;
        setModuleParam: Promisify<
            IPCHandlers[typeof IPC_CHANNELS.SYNTH_SET_MODULE_PARAM]
        >;
        getTransportState: Promisify<
            IPCHandlers[typeof IPC_CHANNELS.SYNTH_GET_TRANSPORT_STATE]
        >;
        enableLink: Promisify<
            IPCHandlers[typeof IPC_CHANNELS.SYNTH_ENABLE_LINK]
        >;
        isAudioThreadPanicked: Promisify<
            IPCHandlers[typeof IPC_CHANNELS.SYNTH_IS_AUDIO_THREAD_PANICKED]
        >;
        restartAudio: Promisify<
            IPCHandlers[typeof IPC_CHANNELS.SYNTH_RESTART_AUDIO]
        >;
        panicLogDir: Promisify<
            IPCHandlers[typeof IPC_CHANNELS.SYNTH_PANIC_LOG_DIR]
        >;
    };
    // Audio device operations
    audio: {
        // New API
        refreshDeviceCache: Promisify<
            IPCHandlers[typeof IPC_CHANNELS.AUDIO_REFRESH_DEVICE_CACHE]
        >;
        getDeviceCache: Promisify<
            IPCHandlers[typeof IPC_CHANNELS.AUDIO_GET_DEVICE_CACHE]
        >;
        getCurrentState: Promisify<
            IPCHandlers[typeof IPC_CHANNELS.AUDIO_GET_CURRENT_STATE]
        >;
        recreateStreams: Promisify<
            IPCHandlers[typeof IPC_CHANNELS.AUDIO_RECREATE_STREAMS]
        >;
        onFallbackWarning: (callback: (warning: string) => void) => () => void;
        onDeviceNotice: (
            callback: (notice: AudioDeviceNotice) => void,
        ) => () => void;
        getInputChannels: Promisify<
            IPCHandlers[typeof IPC_CHANNELS.AUDIO_GET_INPUT_CHANNELS]
        >;
    };
    // MIDI device operations
    midi: {
        getInput: Promisify<IPCHandlers[typeof IPC_CHANNELS.MIDI_GET_INPUT]>;
        setInput: Promisify<IPCHandlers[typeof IPC_CHANNELS.MIDI_SET_INPUT]>;
        keyboardNote: Promisify<
            IPCHandlers[typeof IPC_CHANNELS.MIDI_KEYBOARD_NOTE]
        >;
    };
    trace: {
        open: Promisify<IPCHandlers[typeof IPC_CHANNELS.TRACE_OPEN]>;
        render: Promisify<IPCHandlers[typeof IPC_CHANNELS.TRACE_RENDER]>;
        close: Promisify<IPCHandlers[typeof IPC_CHANNELS.TRACE_CLOSE]>;
        frame: Promisify<IPCHandlers[typeof IPC_CHANNELS.TRACE_FRAME]>;
    };
    // Filesystem operations
    filesystem: {
        selectWorkspace: Promisify<
            IPCHandlers[typeof IPC_CHANNELS.FS_SELECT_WORKSPACE]
        >;
        getWorkspace: Promisify<
            IPCHandlers[typeof IPC_CHANNELS.FS_GET_WORKSPACE]
        >;
        listFiles: Promisify<IPCHandlers[typeof IPC_CHANNELS.FS_LIST_FILES]>;
        /** Calls `callback` when files in the workspace folder change. */
        onTreeChange: (callback: () => void) => () => void;
        readFile: Promisify<IPCHandlers[typeof IPC_CHANNELS.FS_READ_FILE]>;
        writeFile: Promisify<IPCHandlers[typeof IPC_CHANNELS.FS_WRITE_FILE]>;
        renameFile: Promisify<IPCHandlers[typeof IPC_CHANNELS.FS_RENAME_FILE]>;
        deleteFile: Promisify<IPCHandlers[typeof IPC_CHANNELS.FS_DELETE_FILE]>;
        moveFile: Promisify<IPCHandlers[typeof IPC_CHANNELS.FS_MOVE_FILE]>;
        createFolder: Promisify<
            IPCHandlers[typeof IPC_CHANNELS.FS_CREATE_FOLDER]
        >;
        showSaveDialog: Promisify<
            IPCHandlers[typeof IPC_CHANNELS.FS_SHOW_SAVE_DIALOG]
        >;
        showInputDialog: Promisify<
            IPCHandlers[typeof IPC_CHANNELS.FS_SHOW_INPUT_DIALOG]
        >;
        watchOpenFiles: Promisify<
            IPCHandlers[typeof IPC_CHANNELS.FS_WATCH_OPEN_FILES]
        >;
        onFileChanged: (callback: (change: FileChange) => void) => () => void;
    };
    // Menu events
    onMenuNewFile: (callback: () => void) => () => void;
    onMenuSave: (callback: () => void) => () => void;
    onMenuStop: (callback: () => void) => () => void;
    onMenuTogglePerformanceWindow: (callback: () => void) => () => void;
    onMenuCancelQueuedUpdate: (callback: () => void) => () => void;
    onMenuUpdatePatch: (
        callback: (trigger?: QueuedTrigger) => void,
    ) => () => void;
    onMenuUpdatePatchNextBeat: (callback: () => void) => () => void;
    onMenuOpenWorkspace: (callback: () => void) => () => void;
    onMenuCloseBuffer: (callback: () => void) => () => void;
    onMenuToggleRecording: (callback: () => void) => () => void;
    onMenuToggleMixer: (callback: () => void) => () => void;
    onMenuOpenSettings: (callback: () => void) => () => void;
    onMenuOpenEngineHealth: (callback: () => void) => () => void;
    onMenuOpenModuleProfile: (callback: () => void) => () => void;
    // UI operations
    showContextMenu: (options: ContextMenuOptions) => Promise<void>;
    onContextMenuCommand: (
        callback: (action: ContextMenuAction) => void,
    ) => () => void;
    showUnsavedChangesDialog: (fileName: string) => Promise<number>;

    // Performance window
    performanceWindow: {
        /** Tells the main process whether the performance window is open, so it keeps this window painting. */
        setOpen: (open: boolean) => Promise<void>;
    };
    video: {
        getShader: () => Promise<VideoShaderUpdate>;
        onShader: (callback: (update: VideoShaderUpdate) => void) => () => void;
        onUniform: (
            callback: (updates: VideoUniformUpdate[]) => void,
        ) => () => void;
        /** Reads the taps that `restart` names from the engine's newest samples, the rest from where the last pull left off. */
        pull: (restart: VideoRestart) => Promise<VideoPull>;
        /** Asks the system for camera access when it has not been asked; whether it is allowed. */
        requestCameraAccess: () => Promise<boolean>;
        /** The capture source of display number `display`, counting from 1, or why there is none. */
        getScreenSource: (
            display: number,
        ) => Promise<{ id: string } | { error: string }>;
        sendCvValues: (
            values: VideoCvValue[],
            updateId: number,
        ) => Promise<void>;
    };

    // Config operations
    config: {
        read: () => Promise<AppConfig>;
        write: (config: Partial<AppConfig>) => Promise<void>;
        onChange: (callback: (config: AppConfig) => void) => () => void;
    };

    clipboard: {
        writeText: (text: string) => Promise<void>;
    };

    // Keybinding overrides (read `<userData>/keybindings.json`)
    keybindings: {
        getPath: () => Promise<string>;
        readUser: () => Promise<KeybindingOverride[]>;
        ensureFile: () => Promise<string>;
    };

    // Syphon window output (macOS): the helper lives in the main process, so the
    // renderer's command toggles it over IPC.
    syphon: {
        /** Whether Syphon output is available (macOS 14+). */
        isSupported: () => Promise<boolean>;
        /** Toggle publishing; resolves with the result (main shows any dialog). */
        toggle: () => Promise<SyphonToggleResult>;
    };

    // Application (top bar) menu integration
    menu: {
        /** Push command -> accelerator so the app menu shows live shortcuts. */
        setAccelerators: (accelerators: Record<string, string>) => void;
    };

    // Main process log forwarding
    onMainLog: (callback: (entry: MainLogEntry) => void) => () => void;

    // OS shell operations
    shell: {
        openPath: Promisify<IPCHandlers[typeof IPC_CHANNELS.SHELL_OPEN_PATH]>;
    };

    // Update operations
    update: {
        check: () => Promise<void>;
        download: () => Promise<void>;
        install: () => Promise<void>;
        onAvailable: (
            callback: (info: UpdateAvailableInfo) => void,
        ) => () => void;
        onDownloading: (callback: () => void) => () => void;
        onPreparing: (callback: () => void) => () => void;
        onDownloaded: (callback: () => void) => () => void;
        onError: (callback: (message: string) => void) => () => void;
    };

    releaseNotes: {
        whatsNew: Promisify<
            IPCHandlers[typeof IPC_CHANNELS.RELEASE_NOTES_WHATS_NEW]
        >;
        getAll: Promisify<
            IPCHandlers[typeof IPC_CHANNELS.RELEASE_NOTES_GET_ALL]
        >;
        onMenuShow: (callback: () => void) => () => void;
    };

    session: {
        host: (options: HostSessionOptions) => Promise<SessionSnapshot>;
        join: (options: JoinSessionOptions) => Promise<SessionSnapshot>;
        leave: () => Promise<void>;
        approveJoin: (requestId: string) => Promise<void>;
        denyJoin: (requestId: string) => Promise<void>;
        getState: () => Promise<SessionSnapshot>;
        openFile: (relativePath: string) => Promise<{
            content: string;
            savedContent: string;
            state: Uint8Array;
        }>;
        closeFile: (relativePath: string) => Promise<void>;
        openSharedEditor: (relativePath: string) => Promise<void>;
        createUntitled: (content: string) => Promise<{ path: string }>;
        closeSharedEditor: (relativePath: string) => Promise<void>;
        promoteUntitled: (
            untitledPath: string,
            filePath: string,
            content: string,
        ) => Promise<{ path: string; savedContent: string }>;
        getDocState: (relativePath: string) => Promise<Uint8Array | null>;
        applyYjsUpdate: (
            relativePath: string,
            update: Uint8Array,
        ) => Promise<void>;
        updateCursor: (cursor: RemoteCursorState | null) => Promise<void>;
        updateName: (name: string) => Promise<void>;
        commitControl: (
            intent: SemanticControlIntent,
        ) => Promise<ControlCommitResult>;
        sendLiveControl: (event: SessionControlApplyEvent) => Promise<void>;
        setControlLock: (
            bufferPath: string,
            controlId: string,
            locked: boolean,
        ) => Promise<void>;
        playbackRun: (
            bufferPath: string,
            trigger: QueuedTrigger,
            tempoMeta?: {
                tempo: number;
                numerator: number;
                denominator: number;
            },
            scope?: PlaybackRunScope,
        ) => Promise<SessionPlaybackCommand>;
        playbackStop: () => Promise<SessionPlaybackCommand>;
        cancelAssetSync: () => Promise<boolean>;
        claimSlot: (
            bufferPath: string,
            slotId: string,
            mode?: 'auto' | 'explicit',
            takeover?: boolean,
        ) => Promise<SlotClaimResult>;
        releaseSlot: (bufferPath: string, slotId: string) => Promise<boolean>;
        onState: (callback: (snapshot: SessionSnapshot) => void) => () => void;
        onYjsUpdate: (
            callback: (event: SessionYjsUpdateEvent) => void,
        ) => () => void;
        onCursor: (callback: (event: SessionCursorEvent) => void) => () => void;
        onControlApply: (
            callback: (event: SessionControlApplyEvent) => void,
        ) => () => void;
        onPlayback: (
            callback: (command: SessionPlaybackCommand) => void,
        ) => () => void;
        onFileSaved: (
            callback: (event: { filePath: string; content: string }) => void,
        ) => () => void;
        onPathRenamed: (
            callback: (event: SessionPathRenamedEvent) => void,
        ) => () => void;
        onPathDeleted: (
            callback: (event: SessionPathDeletedEvent) => void,
        ) => () => void;
    };
}

const onLanguageStatus = menuEventHandler<[LanguageStatus]>(
    IPC_CHANNELS.LANGUAGE_STATUS,
);
// Main sends the status once the page loads, which can be before the page
// subscribes.
let languageStatus: LanguageStatus | null = null;
onLanguageStatus((status) => {
    languageStatus = status;
});

const electronAPI: ElectronAPI = {
    // Platform info
    platform: process.platform,

    // Schema operations
    getSchemas: (...args) => invokeIPC('GET_SCHEMAS', ...args),

    // DSL operations
    executeDSL: (request) => invokeIPC('DSL_EXECUTE', request),
    languageServer: {
        connect: (id) => ipcRenderer.send(LANGUAGE_SERVER_CONNECT_CHANNEL, id),
        onStatus: (callback) => {
            if (languageStatus) callback(languageStatus);
            return onLanguageStatus(callback);
        },
        patchClosed: (uri) => invokeIPC('LANGUAGE_PATCH_CLOSED', uri),
        retry: () => invokeIPC('LANGUAGE_RETRY'),
    },

    // Synthesizer operations
    synthesizer: {
        getChannels: (...args) => invokeIPC('SYNTH_GET_CHANNELS', ...args),

        getHealth: (...args) => invokeIPC('SYNTH_GET_HEALTH', ...args),

        getModuleProfile: (...args) =>
            invokeIPC('SYNTH_GET_MODULE_PROFILE', ...args),

        setModuleProfilingEnabled: (...args) =>
            invokeIPC('SYNTH_SET_MODULE_PROFILING_ENABLED', ...args),

        setModuleProfilingSampleRate: (...args) =>
            invokeIPC('SYNTH_SET_MODULE_PROFILING_SAMPLE_RATE', ...args),

        getModuleStates: (...args) =>
            invokeIPC('SYNTH_GET_MODULE_STATES', ...args),

        getModuleParams: (...args) =>
            invokeIPC('SYNTH_GET_MODULE_PARAMS', ...args),

        getSampleRate: (...args) => invokeIPC('SYNTH_GET_SAMPLE_RATE', ...args),

        getScopes: (...args) => invokeIPC('SYNTH_GET_SCOPES', ...args),

        updateScope: (...args) => invokeIPC('SYNTH_UPDATE_SCOPE', ...args),

        autoScaleScope: (...args) =>
            invokeIPC('SYNTH_AUTO_SCALE_SCOPE', ...args),

        getVuMeters: (...args) => invokeIPC('SYNTH_GET_VU_METERS', ...args),

        getTransportState: (...args) =>
            invokeIPC('SYNTH_GET_TRANSPORT_STATE', ...args),

        enableLink: (...args) => invokeIPC('SYNTH_ENABLE_LINK', ...args),

        isAudioThreadPanicked: (...args) =>
            invokeIPC('SYNTH_IS_AUDIO_THREAD_PANICKED', ...args),

        restartAudio: (...args) => invokeIPC('SYNTH_RESTART_AUDIO', ...args),

        panicLogDir: (...args) => invokeIPC('SYNTH_PANIC_LOG_DIR', ...args),

        isRecording: (...args) => invokeIPC('SYNTH_IS_RECORDING', ...args),

        isStopped: (...args) => invokeIPC('SYNTH_IS_STOPPED', ...args),

        setModuleParam: (...args) =>
            invokeIPC('SYNTH_SET_MODULE_PARAM', ...args),

        startRecording: (...args) =>
            invokeIPC('SYNTH_START_RECORDING', ...args),

        stop: (...args) => invokeIPC('SYNTH_STOP', ...args),

        cancelQueuedUpdate: (...args) =>
            invokeIPC('SYNTH_CANCEL_QUEUED_UPDATE', ...args),

        stopRecording: (...args) => invokeIPC('SYNTH_STOP_RECORDING', ...args),
    },

    // Audio device operations
    audio: {
        // New API
        refreshDeviceCache: (...args) =>
            invokeIPC('AUDIO_REFRESH_DEVICE_CACHE', ...args),

        getDeviceCache: (...args) =>
            invokeIPC('AUDIO_GET_DEVICE_CACHE', ...args),

        getCurrentState: (...args) =>
            invokeIPC('AUDIO_GET_CURRENT_STATE', ...args),

        recreateStreams: (...args) =>
            invokeIPC('AUDIO_RECREATE_STREAMS', ...args),

        onFallbackWarning: menuEventHandler(
            IPC_CHANNELS.AUDIO_FALLBACK_WARNING,
        ),

        onDeviceNotice: menuEventHandler(IPC_CHANNELS.AUDIO_DEVICE_NOTICE),

        getInputChannels: (...args) =>
            invokeIPC('AUDIO_GET_INPUT_CHANNELS', ...args),
    },

    // MIDI device operations
    midi: {
        getInput: (...args) => invokeIPC('MIDI_GET_INPUT', ...args),

        setInput: (...args) => invokeIPC('MIDI_SET_INPUT', ...args),

        keyboardNote: (...args) => invokeIPC('MIDI_KEYBOARD_NOTE', ...args),
    },

    // Filesystem operations
    filesystem: {
        createFolder: (...args) => invokeIPC('FS_CREATE_FOLDER', ...args),

        deleteFile: (...args) => invokeIPC('FS_DELETE_FILE', ...args),

        getWorkspace: (...args) => invokeIPC('FS_GET_WORKSPACE', ...args),

        listFiles: (...args) => invokeIPC('FS_LIST_FILES', ...args),

        onTreeChange: menuEventHandler(IPC_CHANNELS.FS_TREE_ON_CHANGE),

        moveFile: (...args) => invokeIPC('FS_MOVE_FILE', ...args),

        readFile: (...args) => invokeIPC('FS_READ_FILE', ...args),

        renameFile: (...args) => invokeIPC('FS_RENAME_FILE', ...args),

        selectWorkspace: (...args) => invokeIPC('FS_SELECT_WORKSPACE', ...args),

        showInputDialog: (...args) =>
            invokeIPC('FS_SHOW_INPUT_DIALOG', ...args),

        showSaveDialog: (...args) => invokeIPC('FS_SHOW_SAVE_DIALOG', ...args),

        watchOpenFiles: (...args) => invokeIPC('FS_WATCH_OPEN_FILES', ...args),

        onFileChanged: menuEventHandler(IPC_CHANNELS.FS_ON_FILE_CHANGED),

        writeFile: (...args) => invokeIPC('FS_WRITE_FILE', ...args),
    },

    // Menu events
    onMenuNewFile: menuEventHandler(MENU_CHANNELS.NEW_FILE),
    onMenuSave: menuEventHandler(MENU_CHANNELS.SAVE),
    onMenuStop: menuEventHandler(MENU_CHANNELS.STOP),
    onMenuCancelQueuedUpdate: menuEventHandler(
        MENU_CHANNELS.CANCEL_QUEUED_UPDATE,
    ),
    onMenuUpdatePatch: menuEventHandler(MENU_CHANNELS.UPDATE_PATCH),
    onMenuUpdatePatchNextBeat: menuEventHandler(
        MENU_CHANNELS.UPDATE_PATCH_NEXT_BEAT,
    ),
    onMenuOpenWorkspace: menuEventHandler(MENU_CHANNELS.OPEN_WORKSPACE),
    onMenuCloseBuffer: menuEventHandler(MENU_CHANNELS.CLOSE_BUFFER),
    onMenuToggleRecording: menuEventHandler(MENU_CHANNELS.TOGGLE_RECORDING),
    onMenuToggleMixer: menuEventHandler(MENU_CHANNELS.TOGGLE_MIXER),
    onMenuTogglePerformanceWindow: menuEventHandler(
        MENU_CHANNELS.TOGGLE_PERFORMANCE_WINDOW,
    ),
    onMenuOpenSettings: menuEventHandler(MENU_CHANNELS.OPEN_SETTINGS),
    onMenuOpenEngineHealth: menuEventHandler(MENU_CHANNELS.OPEN_ENGINE_HEALTH),
    onMenuOpenModuleProfile: menuEventHandler(
        MENU_CHANNELS.OPEN_MODULE_PROFILE,
    ),

    trace: {
        open: (...args) => invokeIPC('TRACE_OPEN', ...args),
        render: (...args) => invokeIPC('TRACE_RENDER', ...args),
        close: (...args) => invokeIPC('TRACE_CLOSE', ...args),
        frame: (...args) => invokeIPC('TRACE_FRAME', ...args),
    },

    // UI operations
    showContextMenu: (options) => invokeIPC('SHOW_CONTEXT_MENU', options),
    onContextMenuCommand: menuEventHandler(
        IPC_CHANNELS.ON_CONTEXT_MENU_COMMAND,
    ),
    showUnsavedChangesDialog: (fileName) =>
        invokeIPC('SHOW_UNSAVED_CHANGES_DIALOG', fileName),

    // Performance window
    performanceWindow: {
        setOpen: (open) => invokeIPC('VIDEO_SET_OUTPUT_OPEN', open),
    },
    video: {
        getShader: () => invokeIPC('VIDEO_GET_SHADER'),
        onShader: menuEventHandler<[VideoShaderUpdate]>(
            IPC_CHANNELS.VIDEO_ON_SHADER,
        ),
        onUniform: menuEventHandler<[VideoUniformUpdate[]]>(
            IPC_CHANNELS.VIDEO_ON_UNIFORM,
        ),
        pull: (restart) => invokeIPC('VIDEO_PULL', restart),
        requestCameraAccess: () => invokeIPC('VIDEO_REQUEST_CAMERA'),
        getScreenSource: (display) => invokeIPC('VIDEO_SCREEN_SOURCE', display),
        sendCvValues: (values, updateId) =>
            invokeIPC('VIDEO_CV_VALUES', values, updateId),
    },

    // Config operations
    config: {
        onChange: menuEventHandler(IPC_CHANNELS.CONFIG_ON_CHANGE),
        read: () => invokeIPC('CONFIG_READ'),
        write: (config) => invokeIPC('CONFIG_WRITE', config),
    },

    clipboard: {
        writeText: (text) => invokeIPC('CLIPBOARD_WRITE_TEXT', text),
    },

    // Keybinding overrides
    keybindings: {
        getPath: () => invokeIPC('KEYBINDINGS_GET_PATH'),
        readUser: () => invokeIPC('KEYBINDINGS_READ_USER'),
        ensureFile: () => invokeIPC('KEYBINDINGS_ENSURE_FILE'),
    },

    // Syphon window output (macOS)
    syphon: {
        isSupported: () => invokeIPC('SYPHON_IS_SUPPORTED'),
        toggle: () => invokeIPC('SYPHON_TOGGLE'),
    },

    // Application (top bar) menu integration
    menu: {
        setAccelerators: (accelerators) => {
            void invokeIPC('MENU_SET_ACCELERATORS', accelerators);
        },
    },

    // Main process log forwarding
    onMainLog: menuEventHandler(IPC_CHANNELS.MAIN_LOG),

    // OS shell operations
    shell: {
        openPath: (...args) => invokeIPC('SHELL_OPEN_PATH', ...args),
    },

    // Update operations
    update: {
        check: () => ipcRenderer.invoke(IPC_CHANNELS.UPDATE_CHECK),
        download: () => ipcRenderer.invoke(IPC_CHANNELS.UPDATE_DOWNLOAD),
        install: () => ipcRenderer.invoke(IPC_CHANNELS.UPDATE_INSTALL),
        onAvailable: menuEventHandler<[UpdateAvailableInfo]>(
            IPC_CHANNELS.UPDATE_AVAILABLE,
        ),
        onDownloaded: menuEventHandler(IPC_CHANNELS.UPDATE_DOWNLOADED),
        onDownloading: menuEventHandler(IPC_CHANNELS.UPDATE_DOWNLOADING),
        onPreparing: menuEventHandler(IPC_CHANNELS.UPDATE_PREPARING),
        onError: menuEventHandler<[string]>(IPC_CHANNELS.UPDATE_ERROR),
    },

    releaseNotes: {
        whatsNew: () => invokeIPC('RELEASE_NOTES_WHATS_NEW'),
        getAll: () => invokeIPC('RELEASE_NOTES_GET_ALL'),
        onMenuShow: menuEventHandler(MENU_CHANNELS.SHOW_RELEASE_NOTES),
    },

    session: {
        host: (options) => invokeIPC('SESSION_HOST', options),
        join: (options) => invokeIPC('SESSION_JOIN', options),
        leave: () => invokeIPC('SESSION_LEAVE'),
        approveJoin: (requestId) =>
            invokeIPC('SESSION_APPROVE_JOIN', requestId),
        denyJoin: (requestId) => invokeIPC('SESSION_DENY_JOIN', requestId),
        getState: () => invokeIPC('SESSION_GET_STATE'),
        openFile: (relativePath) =>
            invokeIPC('SESSION_OPEN_FILE', relativePath),
        closeFile: (relativePath) =>
            invokeIPC('SESSION_CLOSE_FILE', relativePath),
        openSharedEditor: (relativePath) =>
            invokeIPC('SESSION_OPEN_SHARED_EDITOR', relativePath),
        createUntitled: (content) =>
            invokeIPC('SESSION_CREATE_UNTITLED', content),
        closeSharedEditor: (relativePath) =>
            invokeIPC('SESSION_CLOSE_SHARED_EDITOR', relativePath),
        promoteUntitled: (untitledPath, filePath, content) =>
            invokeIPC(
                'SESSION_PROMOTE_UNTITLED',
                untitledPath,
                filePath,
                content,
            ),
        getDocState: (relativePath) =>
            invokeIPC('SESSION_GET_DOC_STATE', relativePath),
        applyYjsUpdate: (relativePath, update) =>
            invokeIPC('SESSION_APPLY_YJS_UPDATE', relativePath, update),
        updateCursor: (cursor) => invokeIPC('SESSION_UPDATE_CURSOR', cursor),
        updateName: (name) => invokeIPC('SESSION_UPDATE_NAME', name),
        commitControl: (intent) => invokeIPC('SESSION_COMMIT_CONTROL', intent),
        sendLiveControl: (event) =>
            invokeIPC('SESSION_SEND_LIVE_CONTROL', event),
        setControlLock: (bufferPath, controlId, locked) =>
            invokeIPC(
                'SESSION_SET_CONTROL_LOCK',
                bufferPath,
                controlId,
                locked,
            ),
        playbackRun: (bufferPath, trigger, tempoMeta, scope) =>
            invokeIPC(
                'SESSION_PLAYBACK_RUN',
                bufferPath,
                trigger,
                tempoMeta,
                scope,
            ),
        playbackStop: () => invokeIPC('SESSION_PLAYBACK_STOP'),
        cancelAssetSync: () => invokeIPC('SESSION_CANCEL_ASSET_SYNC'),
        claimSlot: (bufferPath, slotId, mode, takeover) =>
            invokeIPC('SESSION_CLAIM_SLOT', bufferPath, slotId, mode, takeover),
        releaseSlot: (bufferPath, slotId) =>
            invokeIPC('SESSION_RELEASE_SLOT', bufferPath, slotId),
        onState: menuEventHandler<[SessionSnapshot]>(
            IPC_CHANNELS.SESSION_ON_STATE,
        ),
        onYjsUpdate: menuEventHandler<[SessionYjsUpdateEvent]>(
            IPC_CHANNELS.SESSION_ON_YJS_UPDATE,
        ),
        onCursor: menuEventHandler<[SessionCursorEvent]>(
            IPC_CHANNELS.SESSION_ON_CURSOR,
        ),
        onControlApply: menuEventHandler<[SessionControlApplyEvent]>(
            IPC_CHANNELS.SESSION_ON_CONTROL_APPLY,
        ),
        onPlayback: menuEventHandler<[SessionPlaybackCommand]>(
            IPC_CHANNELS.SESSION_ON_PLAYBACK,
        ),
        onFileSaved: menuEventHandler<[{ filePath: string; content: string }]>(
            IPC_CHANNELS.SESSION_ON_FILE_SAVED,
        ),
        onPathRenamed: menuEventHandler<[SessionPathRenamedEvent]>(
            IPC_CHANNELS.SESSION_ON_PATH_RENAMED,
        ),
        onPathDeleted: menuEventHandler<[SessionPathDeletedEvent]>(
            IPC_CHANNELS.SESSION_ON_PATH_DELETED,
        ),
    },
};

// Expose the API to the renderer process
contextBridge.exposeInMainWorld('electronAPI', electronAPI);

// Each reply carries a fresh port, which only a window message can hand over.
ipcRenderer.on(LANGUAGE_SERVER_CONNECT_CHANNEL, (event, { id }) =>
    window.postMessage(
        { id, type: LANGUAGE_SERVER_PORT_MESSAGE },
        '*',
        event.ports,
    ),
);

function menuEventHandler<T extends any[]>(
    channel: string,
): (callback: (...args: T) => void) => () => Electron.IpcRenderer {
    return (callback: (...args: T) => void) => {
        const subscription = (_event: any, ...args: T) => callback(...args);
        ipcRenderer.on(channel, subscription);
        return () => ipcRenderer.removeListener(channel, subscription);
    };
}
