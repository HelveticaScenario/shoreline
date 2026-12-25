// See the Electron documentation for details on how to use preload scripts:
// https://www.electronjs.org/docs/latest/tutorial/process-model#preload-scripts
import { contextBridge, ipcRenderer } from 'electron/renderer';
import {
    AppConfig,
    ContextMenuAction,
    IPC_CHANNELS,
    LANGUAGE_SERVER_CONNECT_CHANNEL,
    LANGUAGE_SERVER_PORT_MESSAGE,
    MENU_CHANNELS,
    MainLogEntry,
    UpdateAvailableInfo,
} from '../shared/ipcTypes';
import type { LanguageStatus } from '../shared/languageTooling';
import type { RunActivity } from '../shared/runActivity';
import type {
    AudioDeviceNotice,
    FileChange,
    QueuedTrigger,
} from '../shared/ipcTypes';
import type {
    SessionControlApplyEvent,
    SessionCursorEvent,
    SessionPathDeletedEvent,
    SessionPathRenamedEvent,
    SessionPlaybackCommand,
    SessionSnapshot,
    SessionYjsUpdateEvent,
} from '../shared/sessionTypes';
import type {
    VideoShaderUpdate,
    VideoUniformUpdate,
} from '../shared/video/videoGraph';
import { type InvokeAPI, invokeAPI, invoker } from './invokeApi';

/** The API beside `InvokeAPI`: the platform, event subscriptions, and calls that return nothing. */
interface PushAPI {
    platform: NodeJS.Platform;
    /** Calls back with each stage of the patch run in flight. */
    onRunActivity: (callback: (activity: RunActivity) => void) => () => void;
    languageServer: {
        /** Connects the renderer's language client to `shoreline-lsp`. Its
         *  message port arrives as a window message carrying `id`, since
         *  ports cannot cross the context bridge. */
        connect: (id: string) => void;
        /** Calls back with every status, starting with the latest so far. */
        onStatus: (callback: (status: LanguageStatus) => void) => () => void;
    };
    audio: {
        onFallbackWarning: (callback: (warning: string) => void) => () => void;
        onDeviceNotice: (
            callback: (notice: AudioDeviceNotice) => void,
        ) => () => void;
    };
    filesystem: {
        /** Calls `callback` when files in the workspace folder change. */
        onTreeChange: (callback: () => void) => () => void;
        onFileChanged: (callback: (change: FileChange) => void) => () => void;
    };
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
    onContextMenuCommand: (
        callback: (action: ContextMenuAction) => void,
    ) => () => void;
    video: {
        onShader: (callback: (update: VideoShaderUpdate) => void) => () => void;
        onUniform: (
            callback: (updates: VideoUniformUpdate[]) => void,
        ) => () => void;
    };
    config: {
        onChange: (callback: (config: AppConfig) => void) => () => void;
    };
    menu: {
        /** Push command -> accelerator so the app menu shows live shortcuts. */
        setAccelerators: (accelerators: Record<string, string>) => void;
    };
    onMainLog: (callback: (entry: MainLogEntry) => void) => () => void;
    update: {
        onAvailable: (
            callback: (info: UpdateAvailableInfo) => void,
        ) => () => void;
        onDownloading: (callback: (version: string) => void) => () => void;
        onPreparing: (callback: () => void) => () => void;
        onDownloaded: (callback: () => void) => () => void;
        onError: (callback: (message: string) => void) => () => void;
    };
    releaseNotes: {
        onMenuShow: (callback: () => void) => () => void;
    };
    session: {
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

/** The API exposed to the renderer process as `window.electronAPI`. */
export type ElectronAPI = InvokeAPI & PushAPI;

const onLanguageStatus = eventHandler<[LanguageStatus]>(
    IPC_CHANNELS.LANGUAGE_STATUS,
);
// Main sends the status once the page loads, which can be before the page
// subscribes.
let languageStatus: LanguageStatus | null = null;
onLanguageStatus((status) => {
    languageStatus = status;
});

const setAccelerators = invoker('MENU_SET_ACCELERATORS');

const pushAPI: PushAPI = {
    platform: process.platform,
    onRunActivity: eventHandler<[RunActivity]>(IPC_CHANNELS.RUN_ACTIVITY),
    languageServer: {
        connect: (id) => ipcRenderer.send(LANGUAGE_SERVER_CONNECT_CHANNEL, id),
        onStatus: (callback) => {
            if (languageStatus) callback(languageStatus);
            return onLanguageStatus(callback);
        },
    },
    audio: {
        onFallbackWarning: eventHandler(IPC_CHANNELS.AUDIO_FALLBACK_WARNING),
        onDeviceNotice: eventHandler(IPC_CHANNELS.AUDIO_DEVICE_NOTICE),
    },
    filesystem: {
        onTreeChange: eventHandler(IPC_CHANNELS.FS_TREE_ON_CHANGE),
        onFileChanged: eventHandler(IPC_CHANNELS.FS_ON_FILE_CHANGED),
    },
    onMenuNewFile: eventHandler(MENU_CHANNELS.NEW_FILE),
    onMenuSave: eventHandler(MENU_CHANNELS.SAVE),
    onMenuStop: eventHandler(MENU_CHANNELS.STOP),
    onMenuCancelQueuedUpdate: eventHandler(MENU_CHANNELS.CANCEL_QUEUED_UPDATE),
    onMenuUpdatePatch: eventHandler(MENU_CHANNELS.UPDATE_PATCH),
    onMenuUpdatePatchNextBeat: eventHandler(
        MENU_CHANNELS.UPDATE_PATCH_NEXT_BEAT,
    ),
    onMenuOpenWorkspace: eventHandler(MENU_CHANNELS.OPEN_WORKSPACE),
    onMenuCloseBuffer: eventHandler(MENU_CHANNELS.CLOSE_BUFFER),
    onMenuToggleRecording: eventHandler(MENU_CHANNELS.TOGGLE_RECORDING),
    onMenuToggleMixer: eventHandler(MENU_CHANNELS.TOGGLE_MIXER),
    onMenuTogglePerformanceWindow: eventHandler(
        MENU_CHANNELS.TOGGLE_PERFORMANCE_WINDOW,
    ),
    onMenuOpenSettings: eventHandler(MENU_CHANNELS.OPEN_SETTINGS),
    onMenuOpenEngineHealth: eventHandler(MENU_CHANNELS.OPEN_ENGINE_HEALTH),
    onMenuOpenModuleProfile: eventHandler(MENU_CHANNELS.OPEN_MODULE_PROFILE),
    onContextMenuCommand: eventHandler(IPC_CHANNELS.ON_CONTEXT_MENU_COMMAND),
    video: {
        onShader: eventHandler<[VideoShaderUpdate]>(
            IPC_CHANNELS.VIDEO_ON_SHADER,
        ),
        onUniform: eventHandler<[VideoUniformUpdate[]]>(
            IPC_CHANNELS.VIDEO_ON_UNIFORM,
        ),
    },
    config: {
        onChange: eventHandler(IPC_CHANNELS.CONFIG_ON_CHANGE),
    },
    menu: {
        setAccelerators: (accelerators) => {
            void setAccelerators(accelerators);
        },
    },
    onMainLog: eventHandler(IPC_CHANNELS.MAIN_LOG),
    update: {
        onAvailable: eventHandler<[UpdateAvailableInfo]>(
            IPC_CHANNELS.UPDATE_AVAILABLE,
        ),
        onDownloaded: eventHandler(IPC_CHANNELS.UPDATE_DOWNLOADED),
        onDownloading: eventHandler<[string]>(IPC_CHANNELS.UPDATE_DOWNLOADING),
        onPreparing: eventHandler(IPC_CHANNELS.UPDATE_PREPARING),
        onError: eventHandler<[string]>(IPC_CHANNELS.UPDATE_ERROR),
    },
    releaseNotes: {
        onMenuShow: eventHandler(MENU_CHANNELS.SHOW_RELEASE_NOTES),
    },
    session: {
        onState: eventHandler<[SessionSnapshot]>(IPC_CHANNELS.SESSION_ON_STATE),
        onYjsUpdate: eventHandler<[SessionYjsUpdateEvent]>(
            IPC_CHANNELS.SESSION_ON_YJS_UPDATE,
        ),
        onCursor: eventHandler<[SessionCursorEvent]>(
            IPC_CHANNELS.SESSION_ON_CURSOR,
        ),
        onControlApply: eventHandler<[SessionControlApplyEvent]>(
            IPC_CHANNELS.SESSION_ON_CONTROL_APPLY,
        ),
        onPlayback: eventHandler<[SessionPlaybackCommand]>(
            IPC_CHANNELS.SESSION_ON_PLAYBACK,
        ),
        onFileSaved: eventHandler<[{ filePath: string; content: string }]>(
            IPC_CHANNELS.SESSION_ON_FILE_SAVED,
        ),
        onPathRenamed: eventHandler<[SessionPathRenamedEvent]>(
            IPC_CHANNELS.SESSION_ON_PATH_RENAMED,
        ),
        onPathDeleted: eventHandler<[SessionPathDeletedEvent]>(
            IPC_CHANNELS.SESSION_ON_PATH_DELETED,
        ),
    },
};

/** Joins the two halves, merging the namespaces both have. */
function mergeAPIs<A extends object, B extends object>(a: A, b: B): A & B {
    const merged = { ...a } as Record<string, unknown>;
    for (const [name, value] of Object.entries(b)) {
        const existing = merged[name];
        merged[name] =
            typeof existing === 'object' && typeof value === 'object'
                ? { ...existing, ...value }
                : value;
    }
    return merged as A & B;
}

const electronAPI: ElectronAPI = mergeAPIs(invokeAPI, pushAPI);

contextBridge.exposeInMainWorld('electronAPI', electronAPI);

// Each reply carries a fresh port, which only a window message can hand over.
ipcRenderer.on(LANGUAGE_SERVER_CONNECT_CHANNEL, (event, { id }) =>
    window.postMessage(
        { id, type: LANGUAGE_SERVER_PORT_MESSAGE },
        '*',
        event.ports,
    ),
);

function eventHandler<T extends any[]>(
    channel: string,
): (callback: (...args: T) => void) => () => Electron.IpcRenderer {
    return (callback: (...args: T) => void) => {
        const subscription = (_event: any, ...args: T) => callback(...args);
        ipcRenderer.on(channel, subscription);
        return () => ipcRenderer.removeListener(channel, subscription);
    };
}
