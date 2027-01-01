import { ipcRenderer } from 'electron/renderer';
import {
    type IPCHandlers,
    IPC_CHANNELS,
    type Promisify,
} from '../shared/ipcTypes';
import { rethrowInvokeError } from './invokeError';

type ChannelKey = keyof typeof IPC_CHANNELS;

/** The renderer-side signature of the invoke channel `K`. */
type Invoke<K extends ChannelKey> = Promisify<
    IPCHandlers[(typeof IPC_CHANNELS)[K]]
>;

type InvokeTable = Record<string, ChannelKey | Record<string, ChannelKey>>;

/** Each table entry as the method that invokes its channel. */
type InvokeAPIOf<T extends InvokeTable> = {
    [N in keyof T]: T[N] extends ChannelKey
        ? Invoke<T[N]>
        : {
              [M in keyof T[N]]: T[N][M] extends ChannelKey
                  ? Invoke<T[N][M]>
                  : never;
          };
};

/**
 * Every renderer method that returns its main-process handler's promise, by
 * the `IPC_CHANNELS` key it forwards to; `IPCHandlers` gives each its signature.
 */
const INVOKE_METHODS = {
    getSchemas: 'GET_SCHEMAS',
    executeDSL: 'DSL_EXECUTE',
    /** The run the engine plays, then the one waiting for its bar. */
    getStandingRuns: 'DSL_STANDING_RUNS',
    languageServer: {
        patchClosed: 'LANGUAGE_PATCH_CLOSED',
        /** Starts the server or its type checker after either stopped. */
        retry: 'LANGUAGE_RETRY',
    },
    synthesizer: {
        getSampleRate: 'SYNTH_GET_SAMPLE_RATE',
        getChannels: 'SYNTH_GET_CHANNELS',
        getScopes: 'SYNTH_GET_SCOPES',
        updateScope: 'SYNTH_UPDATE_SCOPE',
        autoScaleScope: 'SYNTH_AUTO_SCALE_SCOPE',
        getVuMeters: 'SYNTH_GET_VU_METERS',
        getModuleStates: 'SYNTH_GET_MODULE_STATES',
        getModuleParams: 'SYNTH_GET_MODULE_PARAMS',
        startRecording: 'SYNTH_START_RECORDING',
        stopRecording: 'SYNTH_STOP_RECORDING',
        isRecording: 'SYNTH_IS_RECORDING',
        getHealth: 'SYNTH_GET_HEALTH',
        getModuleProfile: 'SYNTH_GET_MODULE_PROFILE',
        setModuleProfilingEnabled: 'SYNTH_SET_MODULE_PROFILING_ENABLED',
        setModuleProfilingSampleRate: 'SYNTH_SET_MODULE_PROFILING_SAMPLE_RATE',
        stop: 'SYNTH_STOP',
        cancelQueuedUpdate: 'SYNTH_CANCEL_QUEUED_UPDATE',
        isStopped: 'SYNTH_IS_STOPPED',
        setModuleParam: 'SYNTH_SET_MODULE_PARAM',
        setMixerMuteSolo: 'SYNTH_SET_MIXER_MUTE_SOLO',
        setVideoStrip: 'SYNTH_SET_VIDEO_STRIP',
        getVideoMix: 'SYNTH_GET_VIDEO_MIX',
        commitLiveControl: 'SYNTH_COMMIT_LIVE_CONTROL',
        getTransportState: 'SYNTH_GET_TRANSPORT_STATE',
        enableLink: 'SYNTH_ENABLE_LINK',
        isAudioThreadPanicked: 'SYNTH_IS_AUDIO_THREAD_PANICKED',
        restartAudio: 'SYNTH_RESTART_AUDIO',
        panicLogDir: 'SYNTH_PANIC_LOG_DIR',
    },
    audio: {
        refreshDeviceCache: 'AUDIO_REFRESH_DEVICE_CACHE',
        getDeviceCache: 'AUDIO_GET_DEVICE_CACHE',
        getCurrentState: 'AUDIO_GET_CURRENT_STATE',
        recreateStreams: 'AUDIO_RECREATE_STREAMS',
        getInputChannels: 'AUDIO_GET_INPUT_CHANNELS',
    },
    midi: {
        getInput: 'MIDI_GET_INPUT',
        setInput: 'MIDI_SET_INPUT',
        keyboardNote: 'MIDI_KEYBOARD_NOTE',
    },
    trace: {
        open: 'TRACE_OPEN',
        render: 'TRACE_RENDER',
        close: 'TRACE_CLOSE',
        frame: 'TRACE_FRAME',
    },
    filesystem: {
        selectWorkspace: 'FS_SELECT_WORKSPACE',
        getWorkspace: 'FS_GET_WORKSPACE',
        listFiles: 'FS_LIST_FILES',
        readFile: 'FS_READ_FILE',
        writeFile: 'FS_WRITE_FILE',
        renameFile: 'FS_RENAME_FILE',
        deleteFile: 'FS_DELETE_FILE',
        moveFile: 'FS_MOVE_FILE',
        createFolder: 'FS_CREATE_FOLDER',
        showSaveDialog: 'FS_SHOW_SAVE_DIALOG',
        showInputDialog: 'FS_SHOW_INPUT_DIALOG',
        watchOpenFiles: 'FS_WATCH_OPEN_FILES',
    },
    showContextMenu: 'SHOW_CONTEXT_MENU',
    showUnsavedChangesDialog: 'SHOW_UNSAVED_CHANGES_DIALOG',
    performanceWindow: {
        /** Tells the main process whether the performance window is open, so it keeps this window painting. */
        setOpen: 'VIDEO_SET_OUTPUT_OPEN',
        /** Fills the display with the performance window, opening it if needed, or leaves fullscreen. */
        toggleFullscreen: 'PERFORMANCE_TOGGLE_FULLSCREEN',
    },
    video: {
        getShader: 'VIDEO_GET_SHADER',
        /** Reads the taps that `restart` names from the engine's newest samples, the rest from where the last pull left off. */
        pull: 'VIDEO_PULL',
        /** Asks the system for camera access when it has not been asked; null when it is allowed, or why it is not. */
        requestCameraAccess: 'VIDEO_REQUEST_CAMERA',
        /** The capture source of display number `display`, counting from 1, or why there is none. */
        getScreenSource: 'VIDEO_SCREEN_SOURCE',
        sendCvValues: 'VIDEO_CV_VALUES',
    },
    config: {
        read: 'CONFIG_READ',
        write: 'CONFIG_WRITE',
    },
    clipboard: {
        writeText: 'CLIPBOARD_WRITE_TEXT',
    },
    /** Overrides read from `<userData>/keybindings.json`. */
    keybindings: {
        getPath: 'KEYBINDINGS_GET_PATH',
        readUser: 'KEYBINDINGS_READ_USER',
        ensureFile: 'KEYBINDINGS_ENSURE_FILE',
    },
    /** Syphon window output (macOS); the helper lives in the main process. */
    syphon: {
        /** Whether Syphon output is available (macOS 14+). */
        isSupported: 'SYPHON_IS_SUPPORTED',
        /** Toggle publishing; resolves with the result (main shows any dialog). */
        toggle: 'SYPHON_TOGGLE',
    },
    shell: {
        openPath: 'SHELL_OPEN_PATH',
    },
    update: {
        check: 'UPDATE_CHECK',
        download: 'UPDATE_DOWNLOAD',
        install: 'UPDATE_INSTALL',
    },
    releaseNotes: {
        whatsNew: 'RELEASE_NOTES_WHATS_NEW',
        getAll: 'RELEASE_NOTES_GET_ALL',
    },
    /** Patch histories: reading, marking and restoring updates. */
    history: {
        get: 'HISTORY_GET',
        source: 'HISTORY_SOURCE',
        tag: 'HISTORY_TAG',
        star: 'HISTORY_STAR',
        holds: 'HISTORY_HOLDS',
        restore: 'HISTORY_RESTORE',
        undoRestore: 'HISTORY_UNDO_RESTORE',
        untitledClosed: 'HISTORY_UNTITLED_CLOSED',
        buffersReopened: 'HISTORY_BUFFERS_REOPENED',
    },
    session: {
        host: 'SESSION_HOST',
        join: 'SESSION_JOIN',
        leave: 'SESSION_LEAVE',
        approveJoin: 'SESSION_APPROVE_JOIN',
        denyJoin: 'SESSION_DENY_JOIN',
        getState: 'SESSION_GET_STATE',
        openFile: 'SESSION_OPEN_FILE',
        closeFile: 'SESSION_CLOSE_FILE',
        getDocState: 'SESSION_GET_DOC_STATE',
        /** Sends an edit, made the `kind` way, to the session. */
        applyYjsUpdate: 'SESSION_APPLY_YJS_UPDATE',
        updateCursor: 'SESSION_UPDATE_CURSOR',
        updateName: 'SESSION_UPDATE_NAME',
        commitControl: 'SESSION_COMMIT_CONTROL',
        sendLiveControl: 'SESSION_SEND_LIVE_CONTROL',
        playbackRun: 'SESSION_PLAYBACK_RUN',
        playbackStop: 'SESSION_PLAYBACK_STOP',
        cancelQueuedUpdate: 'SESSION_CANCEL_QUEUED_UPDATE',
        openSharedEditor: 'SESSION_OPEN_SHARED_EDITOR',
        createUntitled: 'SESSION_CREATE_UNTITLED',
        /** On the host: closes a tab for everyone. Resolves to whether it did, which it does not with unsaved edits unless told to discard them. */
        closeSharedEditor: 'SESSION_CLOSE_SHARED_EDITOR',
        /** On a guest: resolves to whether the host's user has to decide. */
        requestEditorClose: 'SESSION_REQUEST_EDITOR_CLOSE',
        declineClose: 'SESSION_DECLINE_CLOSE',
        promoteUntitled: 'SESSION_PROMOTE_UNTITLED',
        setControlLock: 'SESSION_SET_CONTROL_LOCK',
        cancelAssetSync: 'SESSION_CANCEL_ASSET_SYNC',
    },
} as const satisfies InvokeTable;

/** The methods of `INVOKE_METHODS`, as the renderer calls them. */
export type InvokeAPI = InvokeAPIOf<typeof INVOKE_METHODS>;

/**
 * A method that invokes the channel `key` names. `ipcRenderer.invoke` is
 * untyped; main registers each channel's handler against `IPCHandlers`, which
 * gives the forwarded call its type.
 */
export function invoker<K extends ChannelKey>(key: K): Invoke<K> {
    const channel = IPC_CHANNELS[key];
    return ((...args: unknown[]) =>
        ipcRenderer
            .invoke(channel, ...args)
            .catch(rethrowInvokeError)) as Invoke<K>;
}

function buildInvokeAPI<T extends InvokeTable>(table: T): InvokeAPIOf<T> {
    return Object.fromEntries(
        Object.entries(table).map(([name, entry]) => [
            name,
            typeof entry === 'string'
                ? invoker(entry)
                : Object.fromEntries(
                      Object.entries(entry).map(([method, key]) => [
                          method,
                          invoker(key),
                      ]),
                  ),
        ]),
    ) as InvokeAPIOf<T>;
}

export const invokeAPI: InvokeAPI = buildInvokeAPI(INVOKE_METHODS);
