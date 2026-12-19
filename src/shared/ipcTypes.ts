/**
 * Type-safe IPC channel definitions for @modular/core
 *
 * This file defines all IPC channels with their request/response types.
 * Shared between main and renderer processes.
 */

import { AUDITION_CHANNELS, type AuditionIPCHandlers } from './auditionIpc';
import type { AuditionMark, RunPlay } from './auditionTypes';
import { HISTORY_CHANNELS, type HistoryIPCHandlers } from './historyIpc';
import { SONG_CHANNELS, type SongIPCHandlers } from './song/songIpc';
import type { SongMark } from './song/songTypes';
import {
    SESSION_EDITING_CHANNELS,
    type SessionEditingIPCHandlers,
} from './sessionEditingIpc';
import type { SlotRunRequest, SlotRunResult } from './slotRunIpcTypes';
import type { LiveControlAnchor } from './liveControlSlotSync';
import type { ParamOp } from './paramOps';
import type { PatchLocation, ResolvedInterpolation } from '@shoreline/lang';
import type { AssetKind } from './assetFiles';
import type { CursorStyle } from './cursorStyle';
import type { LanguageStatus } from './languageTooling';
import type { MonospaceFont } from './fonts';
import type { ReleaseNotes } from './releaseNotes';
import type { RunActivity } from './runActivity';
import type {
    ControlCommitResult,
    HostSessionOptions,
    JoinSessionOptions,
    RemoteCursorState,
    SemanticControlIntent,
    SessionControlApplyEvent,
    SessionCursorEvent,
    SessionPathDeletedEvent,
    SessionPathRenamedEvent,
    SessionPlaybackCommand,
    SessionPlaybackRunResult,
    SessionSnapshot,
    SessionYjsUpdateEvent,
} from './sessionTypes';
import type {
    ApplyPatchError,
    AudioConfigOptions,
    AudioDeviceInfo,
    BufferSizeRange,
    CurrentAudioState,
    DeviceCacheSnapshot,
    HostDeviceInfo,
    HostInfo,
    MidiInputInfo,
    PatchGraph,
    QueuedTrigger,
    Scope,
    ScopeBufferKey,
    Synthesizer,
    TraceOptions,
    TraceResult,
    TransportSnapshot,
    UpdateRoute,
} from '@modular/core';
import type { ScopeTimebase } from './dsl/scopeConstants';
import type schemas from '@modular/core/schemas.json';
import type { SliderDefinition } from './dsl/sliderTypes';
import type { ButtonDefinition } from './dsl/buttonTypes';
import type { EqPanelDef } from './dsl/eqPanelTypes';
import type { PianorollDef } from './dsl/pianorollTypes';
import type { KeyframesPanelDef } from './dsl/keyframesPanelTypes';
import type {
    VideoCvValue,
    VideoPreviewSite,
    VideoPull,
    VideoRestart,
    VideoShaderUpdate,
    VideoUniformUpdate,
} from './video/videoGraph';

export type {
    PatchGraph,
    ApplyPatchError,
    AudioDeviceInfo,
    MidiInputInfo,
    HostInfo,
    BufferSizeRange,
    DeviceCacheSnapshot,
    HostDeviceInfo,
    CurrentAudioState,
    AudioConfigOptions,
    TransportSnapshot,
    QueuedTrigger,
};

export interface AudioConfig {
    hostId?: string;
    inputDeviceId?: string | null;
    outputDeviceId?: string;
    sampleRate?: number;
    bufferSize?: number;
}

export type { MonospaceFont, SystemFont } from './fonts';

/** How Format Document quotes strings. `backtick` prints each string as a
 *  template literal wherever the syntax allows one. */
export type QuoteStyle = 'single' | 'double' | 'backtick';

export interface PrettierConfig {
    quotes?: QuoteStyle;
    trailingComma?: 'all' | 'es5' | 'none';
    semi?: boolean;
    tabWidth?: number;
    printWidth?: number;
    bracketSpacing?: boolean;
    useTabs?: boolean;
    /** Keep `.wet()` on the line of the effect it mixes. */
    wetOnSameLine?: boolean;
    [key: string]: unknown;
}

/**
 * One user-keybinding entry persisted in `<userData>/keybindings.json`.
 *
 * Format mirrors VS Code's `keybindings.json`: `key` accepts VS Code chord
 * syntax (`cmd+k cmd+i`), and a `command` prefixed with `-` (or set to `null`)
 * removes a matching binding. `args` is passed verbatim to the command — an
 * object for editor commands (e.g. `{ snippet }`) or omitted.
 */
export interface KeybindingOverride {
    key: string;
    command: string | null;
    when?: string;
    args?: unknown;
}

export interface AppConfig {
    cursorStyle?: CursorStyle;
    font?: MonospaceFont;
    fontLigatures?: boolean;
    fontSize?: number;
    prettier?: PrettierConfig;
    lastOpenedFolder?: string;
    audioConfig?: AudioConfig;
    skippedUpdateVersion?: string;
    /** App version whose release notes were last shown; absent until the first launch records it. */
    lastSeenVersion?: string;
    /** Opacity (0..1) of the dark backing behind each line of code while video shows behind the code. Default 0.6. */
    codeBackdropOpacity?: number;
    /** Shape of the performance window: a fixed aspect ratio, or free. Default 'free'. */
    performanceAspect?: 'free' | '16:9' | '4:3' | '1:1' | '9:16';
    /** Fraction of the performance window's pixels the picture is drawn at (0.1..1). Default 1. */
    performanceScale?: number;
    /** Whether the performance window shows the code. Default true. */
    performanceCodeVisible?: boolean;
    /** Opacity (0..1) of the code in the performance window while it shows. Default 1. */
    performanceCodeOpacity?: number;
    /** Opacity (0..1) of the backing behind each line of code in the performance window. Default 0.6. */
    performanceCodeBacking?: number;
    /** Monospace font of the code in the performance window. Default 'Fira Code'. */
    performanceFont?: MonospaceFont;
    /** Font size (8–160) of the code in the performance window. Default 28. */
    performanceFontSize?: number;
    /** Line height (1–3) of the code in the performance window, as a multiple of its font size. Default 1.4. */
    performanceLineHeight?: number;
    /** Font ligatures in the performance window. Default true. */
    performanceFontLigatures?: boolean;
    /** Line numbers in the performance window. Default false. */
    performanceLineNumbers?: boolean;
    /** How quickly (0..1) the performance window's code scrolls to follow the editor; 1 jumps. Default 0.5. */
    performanceScrollSpeed?: number;
    /** Which side of the window the sidebar sits on. Default 'right'. */
    sidebarSide?: 'left' | 'right';
    /** Where the docs open: a panel under the editor or a sidebar tab. Default 'bottom'. */
    docsLocation?: 'bottom' | 'sidebar';
    /** The panel open under the editor; absent leaves it collapsed. */
    bottomPanel?: 'mixer' | 'docs';
    /** Height in px of the panel under the editor, at least 84. Default 200. */
    bottomPanelHeight?: number;
}

/** Result of toggling the macOS Syphon window-output helper. */
export interface SyphonToggleResult {
    ok: boolean;
    /** Present when `ok` is false — a user-facing reason. */
    reason?: string;
}

/**
 * Log level for main process logs forwarded to renderer
 */
export type MainLogLevel = 'log' | 'info' | 'warn' | 'error' | 'debug';

/**
 * Log entry from main process
 */
export interface MainLogEntry {
    level: MainLogLevel;
    timestamp: number;
    args: unknown[];
}

export interface UpdateAvailableInfo {
    /** Semver string, e.g. "0.0.25" */
    version: string;
    /** URL to the GitHub release page */
    releaseUrl: string;
    /**
     * True on platforms where the app can download and install the update
     * automatically (macOS, Windows). False on Linux, where clicking the
     * primary action opens the release page in the browser instead.
     */
    supportsInAppUpdate: boolean;
    /** The running app's version. */
    currentVersion: string;
    /** Notes for every release after `currentVersion` up to `version`, newest first. */
    releaseNotes: ReleaseNotes[];
    /** Whether installing this update may require changes to the user's patches. */
    hasBreakingChanges: boolean;
}

export interface ChangelogInfo {
    currentVersion: string;
    /** Newest first; may include releases newer than `currentVersion`. */
    releaseNotes: ReleaseNotes[];
    /** The complete changelog on GitHub. */
    fullChangelogUrl: string;
}

export interface WhatsNewInfo {
    currentVersion: string;
    /** Releases the user has not seen notes for yet, newest first; empty when there is nothing to show. */
    releaseNotes: ReleaseNotes[];
}

/** Where the patch builds a module, for errors about it. */
export interface SourceLocationInfo extends PatchLocation {
    /** Whether the module ID was explicitly set by the user */
    idIsExplicit: boolean;
}

export interface DslExecuteRequest extends SlotRunRequest {
    source: string;
    sourceId?: string;
    /** The patch file of the buffer run, absolute; none for an untitled buffer. */
    filePath?: string;
    trigger?: QueuedTrigger;
    /** The bar the run swaps in at: on the session clock while one is active, else the transport's `bar + barPhase`; a passed bar waits for the next beat. */
    atBar?: number;
    uri?: string;
    /** The editor model's version. */
    version?: number;
    /** The `seq` of the session playback command this run applies. */
    sessionSeq?: number;
    /** Set when the run auditions a history node, whose text `source` is. */
    audition?: AuditionMark;
    /** Set when the song plays a cue, or hands its slots back, with `source`. */
    song?: SongMark;
}

/** Scope entry produced by the DSL with editor metadata attached. */
export type AppliedScope = Scope & {
    sourceLocation?: PatchLocation;
    rangeExplicit?: boolean;
    height?: number;
};

/** Patch graph returned from DSL execution with editor scope metadata. */
export type AppliedPatchGraph = Omit<PatchGraph, 'scopes'> & {
    scopes?: AppliedScope[];
};

/** Interactive scope update sent from renderer controls to the engine. */
export interface ScopeIpcUpdate {
    triggerMode?: string;
    triggerThreshold?: number;
    timebase?: ScopeTimebase;
    /** Set a shared trigger master, or `null` to return to per-lane triggering. */
    triggerSource?: ScopeBufferKey | null;
}

export interface DSLExecuteResult extends SlotRunResult {
    success: boolean;
    /** The run gave way to a newer one, a stop or another workspace. */
    cancelled?: true;
    errors?: ApplyPatchError[];
    appliedPatch?: AppliedPatchGraph;
    moduleIdRemap?: Record<string, string>;
    errorMessage?: string;
    /** Map from module ID to source location for error reporting */
    sourceLocationMap?: Record<string, SourceLocationInfo>;
    /** The named values of each template, by the template's `start:end`. */
    interpolationResolutions?: Record<string, ResolvedInterpolation[]>;
    /** Slider definitions created by $slider() DSL function calls */
    sliders?: SliderDefinition[];
    /** Button definitions created by $btn()/$toggleBtn() DSL function calls */
    buttons?: ButtonDefinition[];
    /** Unique ID assigned to this patch update, used for deferred UI updates */
    updateId?: number;
    /** True when the engine holds this update until the next bar or beat. */
    queued?: boolean;
    /**
     * Whether the engine swaps the run in whole or slot by slot, the slots
     * changed alone keeping the rest of the playing patch.
     */
    route?: UpdateRoute;
    /** The slots a slot run sent to the audio thread, each firing alone. */
    sentSlots?: string[];
    /** The trigger the run waits on, raised to land no earlier than a slot run already waiting. */
    trigger?: QueuedTrigger;
    /** The bar the run waits for, on the session clock or the transport. */
    atBar?: number;
    /** Whether each mixer track of the update's patch is heard, by key, as
     *  the engine gates it from every track's mute and solo. */
    mixerGates?: Record<string, boolean>;
    /** The line each call ends on, by the offset of its `PatchLocation`. */
    callEndLines?: Record<number, number>;
    /** Inline panels of the EQs showing one */
    eqPanels?: EqPanelDef[];
    /** One piano roll per `.pianoroll()` call */
    pianorolls?: PianorollDef[];
    /** Inline panels of the keyframes showing one */
    keyframesPanels?: KeyframesPanelDef[];
    /** One entry per `$v.preview` call, in the order the shader draws them */
    videoPreviews?: VideoPreviewSite[];
}

/**
 * File system types
 */
export interface FileTreeEntry {
    name: string;
    path: string; // Relative to workspace root
    type: 'file' | 'directory';
    fileType?: 'patch' | AssetKind;
    children?: FileTreeEntry[];
}

export interface FSOperationResult {
    success: boolean;
    error?: string;
}

export interface FileChange {
    filePath: string;
    content: string;
}

export type FSWriteResult =
    FSOperationResult | { success: false; conflict: true };

export interface WorkspaceFolder {
    path: string;
}

export interface FileContextMenuOptions {
    type: 'file' | 'directory' | 'untitled';
    path?: string;
    /** Set for a workspace asset: which kind of media the file holds. */
    assetKind?: AssetKind;
    bufferId?: string;
    isWorkspaceFile?: boolean;
    isOpenBuffer?: boolean;
    x?: number;
    y?: number;
}

/**
 * One row in the editor context menu, built in the renderer and shipped to
 * the main process, which materializes a native menu.
 *
 *  - `command`: a Shoreline registry command. Clicking echoes `commandId`
 *    back via ON_CONTEXT_MENU_COMMAND and the renderer runs `executeCommand`.
 *  - `role`: a native Electron clipboard role. The OS performs cut/copy/paste
 *    against the focused editor directly — no round-trip — which is also why
 *    they work even though Monaco does not expose clipboard via `getAction`.
 */
export type ContextMenuItemDescriptor =
    | {
          kind: 'command';
          commandId: string;
          label: string;
          enabled: boolean;
          /** Electron accelerator to display (not registered); e.g. `Shift+F12`. */
          accelerator?: string;
      }
    | { kind: 'role'; role: 'cut' | 'copy' | 'paste' }
    | {
          kind: 'submenu';
          label: string;
          items: (ContextMenuItemDescriptor | null)[];
      };

export interface EditorContextMenuOptions {
    type: 'editor';
    /** Items in display order; a `null` entry renders as a separator. */
    items: (ContextMenuItemDescriptor | null)[];
    /** The editor the chosen item acts on. */
    target: 'editor' | 'docsExample';
}

export type ContextMenuOptions =
    FileContextMenuOptions | EditorContextMenuOptions;

export type ContextMenuCommand =
    'save' | 'rename' | 'delete' | 'editor' | 'docsExample' | 'trace';

export interface ContextMenuAction {
    command: ContextMenuCommand;
    path?: string;
    bufferId?: string;
    /** Set for `editor` and `docsExample`: the id to dispatch in the renderer. */
    commandId?: string;
}

/** The banner shown when an audio device changes, goes or comes back. */
export interface AudioDeviceNotice {
    message: string;
    /** Stays up until dismissed or replaced by the next notice. */
    persists: boolean;
    /** The patch that was playing stopped. */
    stopped: boolean;
    /** The recording in progress ended. */
    recordingStopped: boolean;
}

/**
 * IPC Channel names - centralized to avoid typos
 */
export const IPC_CHANNELS = {
    // Schema operations
    GET_SCHEMAS: 'modular:get-schemas',

    // DSL operations
    DSL_EXECUTE: 'modular:dsl:execute',
    RUN_ACTIVITY: 'modular:dsl:run-activity',

    // Language server
    LANGUAGE_STATUS: 'modular:language:status',
    LANGUAGE_RETRY: 'modular:language:retry',
    LANGUAGE_PATCH_CLOSED: 'modular:language:patch-closed',

    // Synthesizer operations
    SYNTH_GET_SAMPLE_RATE: 'modular:synth:get-sample-rate',
    SYNTH_GET_CHANNELS: 'modular:synth:get-channels',
    SYNTH_GET_SCOPES: 'modular:synth:get-scopes',
    SYNTH_UPDATE_SCOPE: 'modular:synth:update-scope',
    SYNTH_AUTO_SCALE_SCOPE: 'modular:synth:auto-scale-scope',
    SYNTH_GET_VU_METERS: 'modular:synth:get-vu-meters',
    SYNTH_START_RECORDING: 'modular:synth:start-recording',
    SYNTH_STOP_RECORDING: 'modular:synth:stop-recording',
    SYNTH_IS_RECORDING: 'modular:synth:is-recording',
    SYNTH_GET_HEALTH: 'modular:synth:get-health',
    SYNTH_GET_MODULE_PROFILE: 'modular:synth:get-module-profile',
    SYNTH_SET_MODULE_PROFILING_ENABLED:
        'modular:synth:set-module-profiling-enabled',
    SYNTH_SET_MODULE_PROFILING_SAMPLE_RATE:
        'modular:synth:set-module-profiling-sample-rate',
    SYNTH_GET_MODULE_STATES: 'modular:synth:get-module-states',
    SYNTH_GET_MODULE_PARAMS: 'modular:synth:get-module-params',
    SYNTH_UPDATE_OUTCOMES: 'modular:synth:update-outcomes',
    SYNTH_STOP: 'modular:synth:stop',
    SYNTH_CANCEL_QUEUED_UPDATE: 'modular:synth:cancel-queued-update',
    SYNTH_IS_STOPPED: 'modular:synth:is-stopped',
    SYNTH_SET_MODULE_PARAM: 'modular:synth:set-module-param',
    SYNTH_SET_MIXER_MUTE_SOLO: 'modular:synth:set-mixer-mute-solo',
    SYNTH_COMMIT_LIVE_CONTROL: 'modular:synth:commit-live-control',
    SYNTH_GET_TRANSPORT_STATE: 'modular:synth:get-transport-state',
    SYNTH_ENABLE_LINK: 'modular:synth:enable-link',
    SYNTH_IS_AUDIO_THREAD_PANICKED: 'modular:synth:is-audio-thread-panicked',
    SYNTH_RESTART_AUDIO: 'modular:synth:restart-audio',
    SYNTH_PANIC_LOG_DIR: 'modular:synth:panic-log-dir',
    SHELL_OPEN_PATH: 'modular:shell:open-path',

    // Audio device operations
    AUDIO_REFRESH_DEVICE_CACHE: 'modular:audio:refresh-device-cache',
    AUDIO_GET_DEVICE_CACHE: 'modular:audio:get-device-cache',
    AUDIO_GET_CURRENT_STATE: 'modular:audio:get-current-state',
    AUDIO_RECREATE_STREAMS: 'modular:audio:recreate-streams',
    AUDIO_GET_INPUT_CHANNELS: 'modular:audio:get-input-channels',
    // Fallback warning notification
    AUDIO_FALLBACK_WARNING: 'modular:audio:fallback-warning',
    // An audio device changed, went away or came back
    AUDIO_DEVICE_NOTICE: 'modular:audio:device-notice',

    // MIDI device operations
    MIDI_GET_INPUT: 'modular:midi:get-input',
    MIDI_SET_INPUT: 'modular:midi:set-input',
    MIDI_KEYBOARD_NOTE: 'modular:midi:keyboard-note',

    // Filesystem operations
    FS_SELECT_WORKSPACE: 'modular:fs:select-workspace',
    FS_GET_WORKSPACE: 'modular:fs:get-workspace',
    FS_LIST_FILES: 'modular:fs:list-files',
    FS_TREE_ON_CHANGE: 'modular:fs:tree-on-change',
    FS_READ_FILE: 'modular:fs:read-file',
    FS_WRITE_FILE: 'modular:fs:write-file',
    FS_RENAME_FILE: 'modular:fs:rename-file',
    FS_DELETE_FILE: 'modular:fs:delete-file',
    FS_MOVE_FILE: 'modular:fs:move-file',
    FS_CREATE_FOLDER: 'modular:fs:create-folder',
    FS_SHOW_SAVE_DIALOG: 'modular:fs:show-save-dialog',
    FS_SHOW_INPUT_DIALOG: 'modular:fs:show-input-dialog',
    FS_WATCH_OPEN_FILES: 'modular:fs:watch-open-files',
    FS_ON_FILE_CHANGED: 'modular:fs:on-file-changed',

    // Trace tool
    TRACE_OPEN: 'modular:trace:open',
    TRACE_RENDER: 'modular:trace:render',
    TRACE_CLOSE: 'modular:trace:close',
    TRACE_FRAME: 'modular:trace:frame',

    // UI operations
    SHOW_CONTEXT_MENU: 'ui:show-context-menu',
    ON_CONTEXT_MENU_COMMAND: 'ui:on-context-menu-command',
    MENU_SET_ACCELERATORS: 'ui:menu-set-accelerators',
    SHOW_UNSAVED_CHANGES_DIALOG: 'ui:show-unsaved-changes-dialog',

    // Config operations
    CONFIG_READ: 'modular:config:read',
    CONFIG_WRITE: 'modular:config:write',
    CONFIG_ON_CHANGE: 'modular:config:on-change',

    // Clipboard
    CLIPBOARD_WRITE_TEXT: 'ui:clipboard-write-text',

    // Keybinding operations
    KEYBINDINGS_GET_PATH: 'modular:keybindings:get-path',
    KEYBINDINGS_READ_USER: 'modular:keybindings:read-user',
    KEYBINDINGS_ENSURE_FILE: 'modular:keybindings:ensure-file',

    // Performance window
    VIDEO_SET_OUTPUT_OPEN: 'modular:video:set-output-open',
    VIDEO_GET_SHADER: 'modular:video:get-shader',
    VIDEO_ON_SHADER: 'modular:video:on-shader',
    VIDEO_ON_UNIFORM: 'modular:video:on-uniform',
    VIDEO_PULL: 'modular:video:pull',
    VIDEO_REQUEST_CAMERA: 'modular:video:request-camera',
    VIDEO_SCREEN_SOURCE: 'modular:video:screen-source',
    VIDEO_CV_VALUES: 'modular:video:cv-values',

    // Syphon window output (macOS)
    SYPHON_TOGGLE: 'modular:syphon:toggle',
    SYPHON_IS_SUPPORTED: 'modular:syphon:is-supported',

    // Main process logging
    MAIN_LOG: 'modular:main:log',

    // Update operations
    UPDATE_CHECK: 'modular:update:check',
    UPDATE_DOWNLOAD: 'modular:update:download',
    UPDATE_INSTALL: 'modular:update:install',
    UPDATE_AVAILABLE: 'modular:update:available',
    UPDATE_DOWNLOADING: 'modular:update:downloading',
    UPDATE_PREPARING: 'modular:update:preparing',
    UPDATE_DOWNLOADED: 'modular:update:downloaded',
    UPDATE_ERROR: 'modular:update:error',

    // Release notes
    RELEASE_NOTES_WHATS_NEW: 'modular:release-notes:whats-new',
    RELEASE_NOTES_GET_ALL: 'modular:release-notes:get-all',

    // Multiplayer session
    SESSION_HOST: 'modular:session:host',
    SESSION_JOIN: 'modular:session:join',
    SESSION_LEAVE: 'modular:session:leave',
    SESSION_APPROVE_JOIN: 'modular:session:approve-join',
    SESSION_DENY_JOIN: 'modular:session:deny-join',
    SESSION_GET_STATE: 'modular:session:get-state',
    SESSION_OPEN_FILE: 'modular:session:open-file',
    SESSION_CLOSE_FILE: 'modular:session:close-file',
    SESSION_GET_DOC_STATE: 'modular:session:get-doc-state',
    SESSION_APPLY_YJS_UPDATE: 'modular:session:apply-yjs-update',
    SESSION_UPDATE_CURSOR: 'modular:session:update-cursor',
    SESSION_UPDATE_NAME: 'modular:session:update-name',
    SESSION_COMMIT_CONTROL: 'modular:session:commit-control',
    SESSION_SEND_LIVE_CONTROL: 'modular:session:send-live-control',
    SESSION_PLAYBACK_RUN: 'modular:session:playback-run',
    SESSION_PLAYBACK_STOP: 'modular:session:playback-stop',
    ...SESSION_EDITING_CHANNELS,
    ...HISTORY_CHANNELS,
    ...AUDITION_CHANNELS,
    ...SONG_CHANNELS,
    SESSION_ON_STATE: 'modular:session:on-state',
    SESSION_ON_YJS_UPDATE: 'modular:session:on-yjs-update',
    SESSION_ON_CURSOR: 'modular:session:on-cursor',
    SESSION_ON_CONTROL_APPLY: 'modular:session:on-control-apply',
    SESSION_ON_PLAYBACK: 'modular:session:on-playback',
    SESSION_ON_FILE_SAVED: 'modular:session:on-file-saved',
    SESSION_ON_PATH_RENAMED: 'modular:session:on-path-renamed',
    SESSION_ON_PATH_DELETED: 'modular:session:on-path-deleted',
} as const;

export const MENU_CHANNELS = {
    CLOSE_BUFFER: 'modular:menu:close-buffer',
    NEW_FILE: 'modular:menu:new-file',
    OPEN_ENGINE_HEALTH: 'modular:menu:open-engine-health',
    OPEN_MODULE_PROFILE: 'modular:menu:open-module-profile',
    OPEN_SETTINGS: 'modular:menu:open-settings',
    OPEN_WORKSPACE: 'modular:menu:open-workspace',
    SAVE: 'modular:menu:save',
    SHOW_RELEASE_NOTES: 'modular:menu:show-release-notes',
    STOP: 'modular:menu:stop',
    CANCEL_QUEUED_UPDATE: 'modular:menu:cancel-queued-update',
    TOGGLE_RECORDING: 'modular:menu:toggle-recording',
    TOGGLE_MIXER: 'modular:menu:toggle-mixer',
    TOGGLE_PERFORMANCE_WINDOW: 'modular:menu:toggle-performance-window',
    UPDATE_PATCH: 'modular:menu:update-patch',
    UPDATE_PATCH_NEXT_BEAT: 'modular:menu:update-patch-next-beat',
} as const;

/**
 * Type-safe request/response pairs for each IPC channel
 */
export interface IPCHandlers
    extends
        SessionEditingIPCHandlers,
        HistoryIPCHandlers,
        AuditionIPCHandlers,
        SongIPCHandlers {
    // Schema operations
    [IPC_CHANNELS.GET_SCHEMAS]: () => typeof schemas;

    // DSL operations
    [IPC_CHANNELS.DSL_EXECUTE]: (
        request: DslExecuteRequest,
    ) => Promise<DSLExecuteResult>;
    /** What the patch run in flight is doing; sent by Main. */
    [IPC_CHANNELS.RUN_ACTIVITY]: (activity: RunActivity) => void;
    /** Starts the language server or its type checker after either stopped. */
    [IPC_CHANNELS.LANGUAGE_RETRY]: () => void;
    /** The editor model at `uri`, which patches ran from, is gone. */
    [IPC_CHANNELS.LANGUAGE_PATCH_CLOSED]: (uri: string) => void;
    [IPC_CHANNELS.LANGUAGE_STATUS]: (status: LanguageStatus) => void;

    // Synthesizer operations
    [IPC_CHANNELS.SYNTH_GET_SAMPLE_RATE]: typeof Synthesizer.prototype.sampleRate;

    [IPC_CHANNELS.SYNTH_GET_CHANNELS]: typeof Synthesizer.prototype.channels;

    [IPC_CHANNELS.SYNTH_GET_SCOPES]: typeof Synthesizer.prototype.getScopes;

    [IPC_CHANNELS.SYNTH_UPDATE_SCOPE]: (
        keys: ScopeBufferKey[],
        update: ScopeIpcUpdate,
    ) => void;

    [IPC_CHANNELS.SYNTH_AUTO_SCALE_SCOPE]: typeof Synthesizer.prototype.autoScaleScope;

    [IPC_CHANNELS.SYNTH_GET_VU_METERS]: typeof Synthesizer.prototype.getVuMeters;

    [IPC_CHANNELS.SYNTH_START_RECORDING]: typeof Synthesizer.prototype.startRecording;

    [IPC_CHANNELS.SYNTH_STOP_RECORDING]: typeof Synthesizer.prototype.stopRecording;

    [IPC_CHANNELS.SYNTH_IS_RECORDING]: typeof Synthesizer.prototype.isRecording;

    [IPC_CHANNELS.SYNTH_GET_HEALTH]: typeof Synthesizer.prototype.getHealth;

    [IPC_CHANNELS.SYNTH_GET_MODULE_PROFILE]: typeof Synthesizer.prototype.getModuleProfile;

    [IPC_CHANNELS.SYNTH_SET_MODULE_PROFILING_ENABLED]: typeof Synthesizer.prototype.setModuleProfilingEnabled;

    [IPC_CHANNELS.SYNTH_SET_MODULE_PROFILING_SAMPLE_RATE]: typeof Synthesizer.prototype.setModuleProfilingSampleRate;

    [IPC_CHANNELS.SYNTH_GET_MODULE_STATES]: typeof Synthesizer.prototype.getModuleStates;

    [IPC_CHANNELS.SYNTH_GET_MODULE_PARAMS]: (
        moduleIds: string[],
    ) => Record<string, object>;

    [IPC_CHANNELS.SYNTH_UPDATE_OUTCOMES]: typeof Synthesizer.prototype.updateOutcomes;

    [IPC_CHANNELS.SYNTH_STOP]: typeof Synthesizer.prototype.stop;

    [IPC_CHANNELS.SYNTH_CANCEL_QUEUED_UPDATE]: typeof Synthesizer.prototype.cancelQueuedUpdate;

    [IPC_CHANNELS.SYNTH_IS_STOPPED]: typeof Synthesizer.prototype.isStopped;

    [IPC_CHANNELS.SYNTH_SET_MODULE_PARAM]: (
        moduleId: string,
        moduleType: string,
        ops: ParamOp[],
    ) => void;

    /** Sets a mixer track's mute and solo (each left out keeps its value) and
     *  returns whether each track of the playing patch is heard, by key. */
    [IPC_CHANNELS.SYNTH_SET_MIXER_MUTE_SOLO]: (
        key: string,
        mute?: boolean,
        solo?: boolean,
    ) => Record<string, boolean>;

    /** Records a control edit the engine applied live (a mute, a slider,
     *  a `$toggleBtn`, a panel) as part of the patch it plays. `liveAnchor`
     *  locates an EQ or keyframes call in the editor's buffer. */
    [IPC_CHANNELS.SYNTH_COMMIT_LIVE_CONTROL]: (
        intent: SemanticControlIntent,
        liveAnchor?: LiveControlAnchor,
    ) => void;

    [IPC_CHANNELS.SYNTH_GET_TRANSPORT_STATE]: typeof Synthesizer.prototype.getTransportState;

    [IPC_CHANNELS.SYNTH_ENABLE_LINK]: typeof Synthesizer.prototype.enableLink;

    [IPC_CHANNELS.SYNTH_IS_AUDIO_THREAD_PANICKED]: typeof Synthesizer.prototype.isAudioThreadPanicked;

    [IPC_CHANNELS.SYNTH_RESTART_AUDIO]: typeof Synthesizer.prototype.restartAudio;

    [IPC_CHANNELS.SYNTH_PANIC_LOG_DIR]: typeof Synthesizer.prototype.panicLogDir;

    [IPC_CHANNELS.SHELL_OPEN_PATH]: (path: string) => Promise<string>;

    // Audio device operations
    [IPC_CHANNELS.AUDIO_REFRESH_DEVICE_CACHE]: typeof Synthesizer.prototype.refreshDeviceCache;
    [IPC_CHANNELS.AUDIO_GET_DEVICE_CACHE]: typeof Synthesizer.prototype.getDeviceCache;
    [IPC_CHANNELS.AUDIO_GET_CURRENT_STATE]: typeof Synthesizer.prototype.getCurrentAudioState;
    [IPC_CHANNELS.AUDIO_RECREATE_STREAMS]: typeof Synthesizer.prototype.recreateStreams;
    [IPC_CHANNELS.AUDIO_GET_INPUT_CHANNELS]: typeof Synthesizer.prototype.inputChannels;
    [IPC_CHANNELS.AUDIO_FALLBACK_WARNING]: (warning: string) => void;
    [IPC_CHANNELS.AUDIO_DEVICE_NOTICE]: (notice: AudioDeviceNotice) => void;

    // MIDI device operations
    [IPC_CHANNELS.MIDI_GET_INPUT]: typeof Synthesizer.prototype.getMidiInputName;
    [IPC_CHANNELS.MIDI_SET_INPUT]: typeof Synthesizer.prototype.setMidiInput;
    [IPC_CHANNELS.MIDI_KEYBOARD_NOTE]: typeof Synthesizer.prototype.sendKeyboardNote;

    // Filesystem operations (IPC automatically promisifies all handlers)
    [IPC_CHANNELS.FS_SELECT_WORKSPACE]: () => WorkspaceFolder | null;
    [IPC_CHANNELS.FS_GET_WORKSPACE]: () => WorkspaceFolder | null;
    [IPC_CHANNELS.FS_LIST_FILES]: () => FileTreeEntry[];
    [IPC_CHANNELS.FS_TREE_ON_CHANGE]: () => void;
    [IPC_CHANNELS.FS_READ_FILE]: (filePath: string) => string;
    /**
     * With `expectedDiskContent`, the write is refused with a `conflict`
     * result when the file holds anything other than that or `content`.
     */
    [IPC_CHANNELS.FS_WRITE_FILE]: (
        filePath: string,
        content: string,
        expectedDiskContent?: string,
    ) => FSWriteResult;
    /** Replace the set of files reported through FS_ON_FILE_CHANGED. */
    [IPC_CHANNELS.FS_WATCH_OPEN_FILES]: (filePaths: string[]) => void;
    [IPC_CHANNELS.FS_RENAME_FILE]: (
        oldPath: string,
        newPath: string,
    ) => FSOperationResult;
    [IPC_CHANNELS.FS_DELETE_FILE]: (
        filePath: string,
    ) => Promise<FSOperationResult>;
    [IPC_CHANNELS.FS_MOVE_FILE]: (
        sourcePath: string,
        destPath: string,
    ) => FSOperationResult;
    [IPC_CHANNELS.FS_CREATE_FOLDER]: (filePath: string) => FSOperationResult;
    [IPC_CHANNELS.FS_SHOW_SAVE_DIALOG]: (defaultPath?: string) => string | null;
    [IPC_CHANNELS.FS_SHOW_INPUT_DIALOG]: (
        title: string,
        defaultValue?: string,
    ) => string | null;

    // Trace tool
    /** Opens a picture of `width × height` RGBA pixels; returns its session id. */
    [IPC_CHANNELS.TRACE_OPEN]: (
        width: number,
        height: number,
        rgba: Uint8Array,
    ) => number;
    /** Resolves to null when a later render of the session starts. */
    [IPC_CHANNELS.TRACE_RENDER]: (
        id: number,
        options: TraceOptions,
    ) => Promise<TraceResult | null>;
    [IPC_CHANNELS.TRACE_CLOSE]: (id: number) => void;
    /** Traces one picture once, such as one frame of a video. */
    [IPC_CHANNELS.TRACE_FRAME]: (
        width: number,
        height: number,
        rgba: Uint8Array,
        options: TraceOptions,
    ) => Promise<TraceResult>;

    // UI operations
    [IPC_CHANNELS.SHOW_CONTEXT_MENU]: (options: ContextMenuOptions) => void;
    [IPC_CHANNELS.ON_CONTEXT_MENU_COMMAND]: (action: ContextMenuAction) => void;
    [IPC_CHANNELS.MENU_SET_ACCELERATORS]: (
        accelerators: Record<string, string>,
    ) => void;
    [IPC_CHANNELS.SHOW_UNSAVED_CHANGES_DIALOG]: (
        fileName: string,
    ) => Promise<number>;

    // Config operations
    [IPC_CHANNELS.CONFIG_READ]: () => AppConfig;
    [IPC_CHANNELS.CONFIG_WRITE]: (config: Partial<AppConfig>) => void;
    [IPC_CHANNELS.CONFIG_ON_CHANGE]: (config: AppConfig) => void;

    // Clipboard
    [IPC_CHANNELS.CLIPBOARD_WRITE_TEXT]: (text: string) => void;

    // Keybinding operations
    [IPC_CHANNELS.KEYBINDINGS_GET_PATH]: () => string;
    [IPC_CHANNELS.KEYBINDINGS_READ_USER]: () => KeybindingOverride[];
    [IPC_CHANNELS.KEYBINDINGS_ENSURE_FILE]: () => string;

    // Performance window
    [IPC_CHANNELS.VIDEO_SET_OUTPUT_OPEN]: (open: boolean) => void;
    [IPC_CHANNELS.VIDEO_GET_SHADER]: () => VideoShaderUpdate;
    [IPC_CHANNELS.VIDEO_CV_VALUES]: (
        values: VideoCvValue[],
        updateId: number,
    ) => void;
    [IPC_CHANNELS.VIDEO_PULL]: (restart: VideoRestart) => VideoPull;
    [IPC_CHANNELS.VIDEO_REQUEST_CAMERA]: () => Promise<boolean>;
    [IPC_CHANNELS.VIDEO_SCREEN_SOURCE]: (
        display: number,
    ) => Promise<{ id: string } | { error: string }>;
    [IPC_CHANNELS.VIDEO_ON_UNIFORM]: (updates: VideoUniformUpdate[]) => void;
    [IPC_CHANNELS.VIDEO_ON_SHADER]: (update: VideoShaderUpdate) => void;

    // Syphon window output (macOS)
    [IPC_CHANNELS.SYPHON_TOGGLE]: () => SyphonToggleResult;
    [IPC_CHANNELS.SYPHON_IS_SUPPORTED]: () => boolean;

    // Main process logging
    [IPC_CHANNELS.MAIN_LOG]: (entry: MainLogEntry) => void;

    /** A watched file changed on disk; `content` is as FS_READ_FILE returns. */
    [IPC_CHANNELS.FS_ON_FILE_CHANGED]: (change: FileChange) => void;

    // Update operations (invokable)
    [IPC_CHANNELS.UPDATE_CHECK]: () => void;
    [IPC_CHANNELS.UPDATE_DOWNLOAD]: () => void;
    [IPC_CHANNELS.UPDATE_INSTALL]: () => void;
    // Update operations (push from main to renderer)
    [IPC_CHANNELS.UPDATE_AVAILABLE]: (info: UpdateAvailableInfo) => void;
    [IPC_CHANNELS.UPDATE_DOWNLOADING]: () => void;
    [IPC_CHANNELS.UPDATE_PREPARING]: () => void;
    [IPC_CHANNELS.UPDATE_DOWNLOADED]: () => void;
    [IPC_CHANNELS.UPDATE_ERROR]: (message: string) => void;

    /**
     * Notes for releases since the last launch, from the bundled changelog.
     * Records the running version as seen, so a second call returns nothing.
     */
    [IPC_CHANNELS.RELEASE_NOTES_WHATS_NEW]: () => WhatsNewInfo;
    /**
     * Every release with notes, published and bundled, newest first. Falls
     * back to the bundled changelog alone when the releases cannot be fetched.
     */
    [IPC_CHANNELS.RELEASE_NOTES_GET_ALL]: () => Promise<ChangelogInfo>;

    // Multiplayer session (invokable)
    [IPC_CHANNELS.SESSION_HOST]: (
        options: HostSessionOptions,
    ) => Promise<SessionSnapshot>;
    [IPC_CHANNELS.SESSION_JOIN]: (
        options: JoinSessionOptions,
    ) => Promise<SessionSnapshot>;
    [IPC_CHANNELS.SESSION_LEAVE]: () => Promise<void>;
    [IPC_CHANNELS.SESSION_APPROVE_JOIN]: (requestId: string) => void;
    [IPC_CHANNELS.SESSION_DENY_JOIN]: (requestId: string) => void;
    [IPC_CHANNELS.SESSION_GET_STATE]: () => SessionSnapshot;
    [IPC_CHANNELS.SESSION_OPEN_FILE]: (
        relativePath: string,
    ) => Promise<{ content: string; savedContent: string; state: Uint8Array }>;
    [IPC_CHANNELS.SESSION_CLOSE_FILE]: (relativePath: string) => void;
    [IPC_CHANNELS.SESSION_GET_DOC_STATE]: (
        relativePath: string,
    ) => Uint8Array | null;
    [IPC_CHANNELS.SESSION_APPLY_YJS_UPDATE]: (
        relativePath: string,
        update: Uint8Array,
    ) => void;
    [IPC_CHANNELS.SESSION_UPDATE_CURSOR]: (
        cursor: RemoteCursorState | null,
    ) => void;
    [IPC_CHANNELS.SESSION_UPDATE_NAME]: (name: string) => void;
    [IPC_CHANNELS.SESSION_COMMIT_CONTROL]: (
        intent: SemanticControlIntent,
    ) => Promise<ControlCommitResult>;
    [IPC_CHANNELS.SESSION_SEND_LIVE_CONTROL]: (
        event: SessionControlApplyEvent,
    ) => void;
    [IPC_CHANNELS.SESSION_PLAYBACK_RUN]: (
        bufferPath: string,
        trigger: QueuedTrigger,
        tempoMeta?: { tempo: number; numerator: number; denominator: number },
        play?: RunPlay,
    ) => Promise<SessionPlaybackRunResult>;
    [IPC_CHANNELS.SESSION_PLAYBACK_STOP]: () => Promise<SessionPlaybackCommand>;
    // Multiplayer session (push from main to renderer)
    [IPC_CHANNELS.SESSION_ON_STATE]: (snapshot: SessionSnapshot) => void;
    [IPC_CHANNELS.SESSION_ON_YJS_UPDATE]: (
        event: SessionYjsUpdateEvent,
    ) => void;
    [IPC_CHANNELS.SESSION_ON_CURSOR]: (event: SessionCursorEvent) => void;
    [IPC_CHANNELS.SESSION_ON_CONTROL_APPLY]: (
        event: SessionControlApplyEvent,
    ) => void;
    [IPC_CHANNELS.SESSION_ON_PLAYBACK]: (
        command: SessionPlaybackCommand,
    ) => void;
    [IPC_CHANNELS.SESSION_ON_FILE_SAVED]: (event: {
        filePath: string;
        content: string;
    }) => void;
    [IPC_CHANNELS.SESSION_ON_PATH_RENAMED]: (
        event: SessionPathRenamedEvent,
    ) => void;
    [IPC_CHANNELS.SESSION_ON_PATH_DELETED]: (
        event: SessionPathDeletedEvent,
    ) => void;
}

/**
 * Type helper to extract request type for a channel
 */
export type IPCRequest<T extends keyof IPCHandlers> = Parameters<
    IPCHandlers[T]
>;

/**
 * Type helper to extract response type for a channel
 */
export type IPCResponse<T extends keyof IPCHandlers> = ReturnType<
    Promisify<IPCHandlers[T]>
>;

export type Promisify<T> = T extends (...args: any[]) => Promise<any>
    ? T
    : T extends (...args: infer P) => infer R
      ? (...args: P) => Promise<R>
      : never;

/** Sent to connect the renderer's language client to `shoreline-lsp`; the
 *  reply on the same channel carries its transferred MessagePort. */
export const LANGUAGE_SERVER_CONNECT_CHANNEL =
    'modular:language-server:connect';

/** The `type` of the window message carrying the language server's port. */
export const LANGUAGE_SERVER_PORT_MESSAGE = 'modular:language-server-port';
