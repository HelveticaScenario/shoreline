import { pathToFileURL } from 'node:url';
import {
    BrowserWindow,
    Menu,
    MenuItem,
    app,
    autoUpdater,
    clipboard,
    dialog,
    globalShortcut,
    ipcMain,
    screen,
    shell,
} from 'electron';
import type {
    ApplyPatchError,
    AudioConfigOptions,
    CurrentAudioState,
    PatchGraph,
    QueuedTrigger,
} from '@modular/core';
import {
    KEYBOARD_MIDI_DEVICE,
    Synthesizer,
    traceFrame,
    validatePatchGraph,
} from '@modular/core';
import schemas from '@modular/core/schemas.json';
import { parse as parseJsonc, type ParseError } from 'jsonc-parser';
import type {
    IPCHandlers,
    ContextMenuOptions,
    EditorContextMenuOptions,
    AudioDeviceNotice,
    DslExecuteRequest,
    DSLExecuteResult,
    KeybindingOverride,
    MainLogLevel,
    FileTreeEntry,
    MainLogEntry,
    SyphonToggleResult,
    UpdateAvailableInfo,
} from '../shared/ipcTypes';
import {
    IPC_CHANNELS,
    LANGUAGE_SERVER_CONNECT_CHANNEL,
    MENU_CHANNELS,
} from '../shared/ipcTypes';
import type { LanguageStatus } from '../shared/languageTooling';
import {
    stampPatchVersionSource,
    stripPatchVersionStamp,
} from '../shared/patchVersionStamp';
import {
    isPatchPath,
    PATCH_EXTENSION,
    PATCH_FILE_FILTER,
} from '../shared/patchFiles';
import { reconcilePatchBySimilarity } from './patchSimilarityRemap';
import { codeStyleFromPrettier } from '@shoreline/lang';
import { resolvePrettierOptions } from '../shared/dsl/prettierOptions';
import { SessionManager } from './session/sessionManager';
import {
    fromSessionRelativePath,
    isSessionUntitledPath,
    normalizeSessionRelPath,
    toSessionRelativePath,
} from '../shared/sessionPaths';
import { VideoTapSlots } from './videoTapSlots';
import type { CompiledVideoShader } from '../shared/video/videoGraph';
import { AppliedPatchState } from './appliedPatchState';
import { isBufferSwitch } from './bufferSwitch';
import { createConfigStore, type AppConfig } from './appConfig';
import { createFallbackWarningChannel } from './fallbackWarning';
import {
    audioDeviceNotice,
    appliedSettingsNotice,
    pollAudioDevices,
    AUDIO_DEVICE_POLL_MS,
} from './audioDevicePoll';
import { bundledChangelog, fetchPublishedReleases } from './releaseNotesSource';
import {
    isNewerVersion,
    mergeReleaseNotes,
    releasesInRange,
    updateHasBreakingChanges,
    whatsNewSince,
    type ReleaseNotes,
} from '../shared/releaseNotes';
import {
    handleMediaProtocol,
    mediaFileExists,
    registerMediaScheme,
} from './mediaProtocol';
import {
    getVideoShader,
    isLiveVideoUpdate,
    pullVideo,
    setVideoControl,
    setVideoTapSource,
    setVideoTarget,
    updateVideoShader,
} from './videoBridge';
import { PERFORMANCE_WINDOW_NAME } from '../shared/video/performanceWindowName';
import { serializeForIPC } from './serializeForIPC';
import { resolveWorkspacePath } from './workspacePaths';
import { isIgnoredName, readWorkspaceTree } from './workspaceTree';
import { builtinAssetsDir } from './builtinAssetsDir';
import {
    closeAllTraceSessions,
    closeTraceSession,
    openTraceSession,
    renderTrace,
} from './traceTool';
import { SyphonBridge, type SyphonStatus } from './syphon/SyphonBridge';
import { syphonAction, type SyphonTarget } from './syphon/syphonTarget';
import { requestCameraAccess, screenSource } from './liveSources';
import {
    getPerformanceWindow,
    performanceFullscreenMenu,
    setPerformanceAspect,
    togglePerformanceWindow,
    trackPerformanceWindow,
} from './performanceWindow';
import type { DSLExecutionResult } from './dsl/executor';
import {
    executeSl2Subprograms,
    type Sl2SubprogramResult,
    type Sl2SubprogramTranspiler,
} from './dsl/slotExecutor';
import { SlotRegistry } from './dsl/slotRegistry';
import {
    extractPreloadAssetTargets,
    mapConcurrent,
} from './session/assetHelpers';
import { patchRefusal } from './dsl/patchRefusal';
import { PatchRuns } from './dsl/patchRuns';
import { isQueued, prepareRetry, waitsForBar } from './patchUpdateRetry';
import { editedValue, setValue } from '../shared/paramOps';
import { buildDeclarations } from './dsl/typescriptLibGen';
import { LspSupervisor } from './languageService/supervisor';
import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import { promises as fsPromises } from 'fs';
import * as path from 'path';
import { createOpenFileWatcher } from './openFileWatcher';
import { createSyxVoiceNames } from './syxVoiceNames';
import { workspaceAssets } from './workspaceAssets';
import { z } from 'zod';

// Enable Node's source-map support so production stack traces (panics, errors)
// resolve to original TypeScript locations using the external `.map` files
// emitted next to the bundles. The `--enable-source-maps` CLI/NODE_OPTIONS
// routes are disabled by the packaged app's fuses, so enable it in code.
process.setSourceMapsEnabled(true);

// When the window is fully covered, Chromium's native occlusion detection marks
// it occluded and stops painting the renderer — which freezes the Syphon output
// (the window's backing stops updating, so ScreenCaptureKit captures a stale
// frame). Disabling occlusion keeps the renderer painting while obscured.
//
// This switch must be set before app `ready`, before we know whether the user
// will ever enable Syphon, so it is necessarily global rather than gated on the
// feature. The only residual cost is that a *fully covered* Shoreline window
// keeps compositing; the heavier background timer/rAF throttling IS gated on the
// feature at runtime — see applySyphonRenderTuning().
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');

/**
 * With MODULAR_BACKGROUND_LAUNCH=1 (set by agents and test harnesses), the app
 * never activates and its windows open at the back of the window stack, so a
 * launch never covers or takes focus from the app the user is working in.
 * The accessory policy also drops the Dock icon and menu bar.
 */
const BACKGROUND_LAUNCH = process.env.MODULAR_BACKGROUND_LAUNCH === '1';
if (BACKGROUND_LAUNCH && process.platform === 'darwin') {
    app.setActivationPolicy('accessory');
}

/** Show a window created with `show: false` behind every other window. */
function showInBackground(win: BrowserWindow): void {
    if (process.platform !== 'darwin') {
        // Windows and Linux show an inactive window on top, so it is placed
        // left of every display instead; it still renders, since native
        // occlusion tracking is off.
        const [width] = win.getSize();
        const left = Math.min(
            ...screen.getAllDisplays().map((d) => d.bounds.x),
        );
        win.setPosition(left - width - 100, 0);
        win.setSkipTaskbar(true);
    }
    win.showInactive();
    // On macOS, blurring an inactive window orders it to the back.
    win.blur();
}

// This allows TypeScript to pick up the magic constants that's auto-generated by Forge's Vite
// Plugin that tells the Electron app where to look for the Vite-bundled app code (depending on
// Whether you're running in development or production).
declare const MAIN_WINDOW_VITE_DEV_SERVER_URL: string;
declare const MAIN_WINDOW_VITE_NAME: string;

// Declare mainWindow early so log forwarding can reference it
let mainWindow: BrowserWindow | null = null;

// Headless ScreenCaptureKit -> Syphon companion (macOS only); created on ready.
let syphonBridge: SyphonBridge | null = null;
const SYPHON_MENU_ITEM_ID = 'syphon-toggle';
const SYPHON_PERFORMANCE_MENU_ITEM_ID = 'syphon-toggle-performance';
/** The window Syphon publishes while it is on. */
let syphonTarget: SyphonTarget = 'editor';

/**
 * Whether the View-menu checkbox for `target` is checked. It follows the
 * bridge's enabled intent, which holds steady while the helper process exits
 * or crash-restarts.
 */
function syphonPublishing(target: SyphonTarget): boolean {
    return (syphonBridge?.isEnabled ?? false) && syphonTarget === target;
}

/** Reflect publishing state in the View-menu checkboxes. */
function syncSyphonMenuItem(): void {
    const menu = Menu.getApplicationMenu();
    const editor = menu?.getMenuItemById(SYPHON_MENU_ITEM_ID);
    if (editor) editor.checked = syphonPublishing('editor');
    const performance = menu?.getMenuItemById(SYPHON_PERFORMANCE_MENU_ITEM_ID);
    if (performance) performance.checked = syphonPublishing('performance');
}

/** Whether the performance window is open; it shows frames this window draws. */
let performanceOutputOpen = false;

/**
 * While Syphon is publishing or the performance window is open, keep the
 * renderer painting at full rate even when the window is backgrounded or
 * minimized, so the captured feed and the performance window never throttle.
 * Restored to the power-saving default once neither is the case. (The
 * companion occlusion switch is global and can't be gated this way — see the
 * top of this file.)
 */
function applySyphonRenderTuning(): void {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const publishing = syphonBridge?.isEnabled ?? false;
    mainWindow.webContents.setBackgroundThrottling(
        !(publishing || performanceOutputOpen),
    );
}

/** Construct the Syphon bridge (macOS only) and route status changes to the UI. */
function setupSyphonBridge(): void {
    if (!SyphonBridge.supported) return;
    syphonBridge = new SyphonBridge({
        onStatusChange: (status: SyphonStatus) => {
            syncSyphonMenuItem();
            applySyphonRenderTuning();
            if (status === 'permission_required') {
                promptScreenRecordingPermission();
            }
        },
    });
}

function promptScreenRecordingPermission(): void {
    // In dev, macOS attributes Screen Recording to the *responsible process* —
    // the app that launched the `pnpm start` process tree (your terminal or
    // editor, e.g. Visual Studio Code), not "Shoreline"/"Electron". A packaged
    // build run from Finder attributes it to Shoreline.app, which is the real
    // behavior the dialog below describes.
    if (!app.isPackaged) {
        console.warn(
            '[syphon-bridge] Dev permission note: grant Screen Recording to the app ' +
                'that launched `pnpm start` (your terminal / VS Code), then fully quit ' +
                'and reopen it. Granting "Shoreline"/"Electron"/"shoreline-syphon" will ' +
                'not help in dev. Test the real Shoreline.app attribution via `pnpm package`.',
        );
    }
    if (!mainWindow || mainWindow.isDestroyed()) return;
    void dialog
        .showMessageBox(mainWindow, {
            buttons: ['Open System Settings', 'Not Now'],
            defaultId: 0,
            detail:
                'To publish the Shoreline window to Syphon, allow Shoreline under ' +
                'Privacy & Security → Screen & System Audio Recording, then enable ' +
                '“Toggle Syphon Output” again.',
            message: 'Screen Recording permission needed',
            type: 'info',
        })
        .then((res) => {
            if (res.response === 0) {
                void shell.openExternal(
                    'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
                );
            }
        });
}

/**
 * Toggles Syphon publishing for the View-menu checkboxes and the
 * `shoreline.toggleSyphon` command, which share its failure dialog.
 * `requested` names the window a checkbox stands for; the command names none
 * (see {@link syphonAction}).
 */
function toggleSyphonPublish(requested?: SyphonTarget): SyphonToggleResult {
    let result: SyphonToggleResult = {
        ok: false,
        reason: SyphonBridge.unsupportedReason,
    };
    if (syphonBridge) {
        const action = syphonAction(
            syphonBridge.isEnabled,
            syphonTarget,
            requested,
        );
        const target = requested ?? 'editor';
        const window =
            target === 'performance' ? getPerformanceWindow() : mainWindow;
        if (action === 'stop') {
            syphonBridge.stop();
            result = { ok: true };
        } else if (!window || window.isDestroyed()) {
            result = {
                ok: false,
                reason:
                    target === 'performance'
                        ? 'Open the performance window first.'
                        : 'No window is available to publish.',
            };
        } else {
            if (action === 'switch') syphonBridge.stop();
            syphonTarget = target;
            result = syphonBridge.start(window);
        }
    }
    syncSyphonMenuItem();
    if (
        !result.ok &&
        result.reason &&
        mainWindow &&
        !mainWindow.isDestroyed()
    ) {
        void dialog.showMessageBox(mainWindow, {
            buttons: ['OK'],
            detail: result.reason,
            message: 'Could not start Syphon output',
            type: 'warning',
        });
    }
    return result;
}

// ========================================================================
// Main Process Log Forwarding
// ========================================================================
// Queue logs until the renderer is ready, then forward all logs to renderer
const pendingLogEntries: MainLogEntry[] = [];
let rendererReady = false;

function sendLogToRenderer(entry: MainLogEntry) {
    if (mainWindow && !mainWindow.isDestroyed() && rendererReady) {
        mainWindow.webContents.send(IPC_CHANNELS.MAIN_LOG, entry);
    } else {
        // Queue log entries until renderer is ready
        pendingLogEntries.push(entry);
    }
}

function flushPendingLogs() {
    if (mainWindow && !mainWindow.isDestroyed()) {
        rendererReady = true;
        for (const entry of pendingLogEntries) {
            mainWindow.webContents.send(IPC_CHANNELS.MAIN_LOG, entry);
        }
        pendingLogEntries.length = 0;
    }
}

// Intercept console methods to forward to renderer
const originalConsole = {
    debug: console.debug.bind(console),
    error: console.error.bind(console),
    info: console.info.bind(console),
    log: console.log.bind(console),
    warn: console.warn.bind(console),
};

function createLogInterceptor(level: MainLogLevel) {
    return (...args: unknown[]) => {
        // Always call original console method first
        originalConsole[level](...args);

        // Forward to renderer (serialize args to handle non-transferable values)
        const entry: MainLogEntry = {
            args: args.map((arg) => serializeForIPC(arg)),
            level,
            timestamp: Date.now(),
        };
        sendLogToRenderer(entry);
    };
}

console.log = createLogInterceptor('log');
console.info = createLogInterceptor('info');
console.warn = createLogInterceptor('warn');
console.error = createLogInterceptor('error');
console.debug = createLogInterceptor('debug');

// ========================================================================
// Update Service
// ========================================================================

const GITHUB_REPO = 'HelveticaScenario/shoreline';
const FULL_CHANGELOG_URL = `https://github.com/${GITHUB_REPO}/blob/master/CHANGELOG.md`;
const UPDATE_FEED_URL = `https://update.electronjs.org/${GITHUB_REPO}`;

/** True on platforms where autoUpdater (Squirrel) is supported */
const supportsAutoUpdater =
    process.platform === 'darwin' || process.platform === 'win32';

/**
 * Latest release URL from the GitHub API check, stored so the Linux
 * fallback in UPDATE_DOWNLOAD can open it in the browser.
 */
let latestReleaseUrl: string | null = null;

function sendUpdateEvent(channel: string, ...args: unknown[]) {
    if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(channel, ...args);
    }
}

/**
 * Fetches the published releases from the GitHub API and pushes
 * UPDATE_AVAILABLE to the renderer if a newer version is available and not
 * skipped, with the notes of every release between the running version and
 * the latest. Does NOT trigger any download.
 */
async function checkForUpdateAvailability(): Promise<void> {
    try {
        const releases = await fetchPublishedReleases(GITHUB_REPO);
        const latest = releases?.[0];
        if (!latest) {
            return;
        }
        const latestVersion = latest.notes.version;
        const currentVersion = app.getVersion();
        if (!isNewerVersion(latestVersion, currentVersion)) {
            return;
        }

        const config = configStore.load();
        if (config.skippedUpdateVersion === latestVersion) {
            return;
        }

        latestReleaseUrl = latest.url;

        const releaseNotes = releasesInRange(
            releases.map((release) => release.notes),
            currentVersion,
            latestVersion,
        );
        const info: UpdateAvailableInfo = {
            currentVersion,
            hasBreakingChanges: updateHasBreakingChanges(
                releaseNotes,
                currentVersion,
                latestVersion,
            ),
            releaseNotes,
            releaseUrl: latest.url,
            supportsInAppUpdate: supportsAutoUpdater,
            version: latestVersion,
        };
        sendUpdateEvent(IPC_CHANNELS.UPDATE_AVAILABLE, info);
    } catch (err) {
        console.warn('[update] Version check failed:', err);
    }
}

/**
 * The GitHub API availability check (checkForUpdateAvailability) is uncached
 * and sees a new release instantly, but the Squirrel feed
 * (update.electronjs.org) caches releases for several minutes. During that
 * window the feed still reports the old version, so autoUpdater fires
 * `update-not-available` even though the user accepted a real update. Retry
 * the feed until it catches up before surfacing anything, and only then show a
 * transient (not error) message.
 */
const UPDATE_FEED_RETRY_DELAY_MS = 60_000;
const UPDATE_FEED_MAX_RETRIES = 10;
let updateDownloadActive = false;
let updateFeedRetries = 0;
let updateRetryTimer: NodeJS.Timeout | null = null;

/**
 * Initialise the autoUpdater feed URL and event listeners.
 * Called once, after app.ready, only in packaged builds on supported platforms.
 */
function initAutoUpdater(): void {
    if (!supportsAutoUpdater) {
        return;
    }

    // Update.electronjs.org maps plain "darwin" to "darwin-x64", so we must
    // Include the arch explicitly so it serves the arm64 asset on Apple Silicon.
    const feedPlatform =
        process.platform === 'darwin'
            ? `darwin-${process.arch}` // E.g. "darwin-arm64" or "darwin-x64"
            : process.platform;
    autoUpdater.setFeedURL({
        url: `${UPDATE_FEED_URL}/${feedPlatform}/${app.getVersion()}`,
    });

    autoUpdater.on('update-downloaded', () => {
        updateDownloadActive = false;
        sendUpdateEvent(IPC_CHANNELS.UPDATE_DOWNLOADED);
    });

    autoUpdater.on('update-not-available', () => {
        // checkForUpdates() only runs after the user accepted an update the
        // GitHub API reported, so reaching here means the Squirrel feed is
        // lagging behind that release. Retry until it catches up, then fall
        // back to a transient message rather than a hard error.
        if (!updateDownloadActive) {
            return;
        }
        if (updateFeedRetries < UPDATE_FEED_MAX_RETRIES) {
            updateFeedRetries += 1;
            sendUpdateEvent(IPC_CHANNELS.UPDATE_PREPARING);
            updateRetryTimer = setTimeout(() => {
                if (updateDownloadActive) {
                    autoUpdater.checkForUpdates();
                }
            }, UPDATE_FEED_RETRY_DELAY_MS);
            return;
        }
        updateDownloadActive = false;
        sendUpdateEvent(
            IPC_CHANNELS.UPDATE_ERROR,
            'The new release is still propagating from the update service and is not downloadable yet. Try again in a few minutes.',
        );
    });

    autoUpdater.on('error', (err: Error) => {
        updateDownloadActive = false;
        console.error('[update] autoUpdater error:', err.message);
        sendUpdateEvent(IPC_CHANNELS.UPDATE_ERROR, err.message);
    });
}

// ========================================================================

// The single-instance lock and Chromium's profile storage are both keyed on the
// userData directory, so each dev checkout gets its own to run alongside the
// packaged app and dev builds from other worktrees. Must run before anything
// reads userData. The macOS menu bar and Dock name come from the dev
// Electron.app bundle, which scripts/patch-electron-plist.mjs renames to match.
// An explicit --user-data-dir (the E2E fixtures' isolated profile) wins.
if (!app.isPackaged && !app.commandLine.hasSwitch('user-data-dir')) {
    const devName = `${app.name} Dev (${path.basename(app.getAppPath())})`;
    app.setPath('userData', path.join(app.getPath('appData'), devName));
    app.setName(devName);
}
// A background launch gets a fresh profile, so it never shares the lock,
// config, or unsaved buffers with an instance the user is running.
if (BACKGROUND_LAUNCH && !app.commandLine.hasSwitch('user-data-dir')) {
    const profile = fs.mkdtempSync(
        path.join(os.tmpdir(), 'shoreline-background-'),
    );
    app.setPath('userData', profile);
    process.on('exit', () =>
        fs.rmSync(profile, { force: true, recursive: true }),
    );
}

// Enforce single instance
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
    app.quit();
} else {
    app.on('second-instance', () => {
        // Focus the existing window if someone tries to open a second instance
        const windows = BrowserWindow.getAllWindows();
        if (windows.length > 0) {
            const existingWindow = windows[0];
            if (existingWindow.isMinimized()) {
                existingWindow.restore();
            }
            existingWindow.focus();
        }
    });
}

// Config persistence - defined early so we can load before synth creation
let CONFIG_FILE: string;
try {
    CONFIG_FILE = path.join(app.getPath('userData'), 'config.json');
} catch (error) {
    console.error('Error determining config file path:', error);
    CONFIG_FILE = 'config.json';
}

// User keybinding overrides live alongside the main config file. The renderer
// loader merges them on top of the default keymap shipped in defaultKeymap.ts.
let KEYBINDINGS_FILE: string;
try {
    KEYBINDINGS_FILE = path.join(app.getPath('userData'), 'keybindings.json');
} catch (error) {
    console.error('Error determining keybindings file path:', error);
    KEYBINDINGS_FILE = 'keybindings.json';
}

const configStore = createConfigStore(CONFIG_FILE);

// Every release writes the config file at startup, so its absence here means
// this is the app's first launch on this machine.
const isFreshInstall = !fs.existsSync(CONFIG_FILE);
// Seeded before any startup write, which would otherwise create the file
// without the first-launch defaults.
configStore.ensureExists();

// Load saved config to pass to synthesizer. MODULAR_AUDIO_OUTPUT_DEVICE and
// MODULAR_AUDIO_INPUT_DEVICE override the saved devices, so agents and tests
// can keep their audio off the user's speakers and microphone.
const savedConfig = configStore.load();
const savedAudio = savedConfig.audioConfig;
const outputDeviceOverride = process.env.MODULAR_AUDIO_OUTPUT_DEVICE;
const inputDeviceOverride = process.env.MODULAR_AUDIO_INPUT_DEVICE;
const audioConfigOptions: AudioConfigOptions | undefined =
    savedAudio || outputDeviceOverride || inputDeviceOverride
        ? {
              bufferSize: savedAudio?.bufferSize ?? undefined,
              hostId: savedAudio?.hostId ?? undefined,
              inputDeviceId:
                  inputDeviceOverride ?? savedAudio?.inputDeviceId ?? undefined,
              outputDeviceId:
                  outputDeviceOverride ??
                  savedAudio?.outputDeviceId ??
                  undefined,
              sampleRate: savedAudio?.sampleRate ?? undefined,
          }
        : undefined;

// Initialize the synthesizer instance with saved config
console.log('Initializing Synthesizer with config:', audioConfigOptions);
const synth = new Synthesizer(audioConfigOptions);
synth.setBuiltinAssets(builtinAssetsDir());

// Get the actual audio state after construction (may have fallen back to defaults)
const actualAudioState = synth.getCurrentAudioState();
console.log('Actual audio state after construction:', actualAudioState);

// Forwards device-fallback warnings to the renderer's AUDIO_FALLBACK_WARNING
// channel; a warning raised here at startup is held until the main window
// loads.
const fallbackWarnings = createFallbackWarningChannel();

// Check for fallback warning and update saved config if devices changed
if (actualAudioState.fallbackWarning) {
    console.warn(
        'Audio device fallback occurred:',
        actualAudioState.fallbackWarning,
    );
    fallbackWarnings.report(actualAudioState.fallbackWarning);
}

// The saved config holds the settings the user chose. A launch that falls
// back from them (another host, a rate the output cannot run) saves what
// opened; a chosen device that is not connected stays saved with its
// settings.
function chosenAudioConfig(state: CurrentAudioState) {
    return {
        bufferSize: state.chosenBufferSize ?? undefined,
        hostId: state.hostId,
        inputDeviceId: state.chosenInputDeviceId ?? null,
        outputDeviceId: state.chosenOutputDeviceId ?? undefined,
        sampleRate: state.chosenSampleRate,
    };
}

const actualConfig = configStore.load();
const chosenConfig = chosenAudioConfig(actualAudioState);
const configNeedsUpdate =
    actualConfig.audioConfig?.hostId !== chosenConfig.hostId ||
    actualConfig.audioConfig?.outputDeviceId !== chosenConfig.outputDeviceId ||
    (actualConfig.audioConfig?.inputDeviceId ?? null) !==
        chosenConfig.inputDeviceId ||
    actualConfig.audioConfig?.sampleRate !== chosenConfig.sampleRate ||
    actualConfig.audioConfig?.bufferSize !== chosenConfig.bufferSize;

if (configNeedsUpdate) {
    configStore.update((config) => {
        config.audioConfig = chosenConfig;
    });
    console.log('Saved updated audio config after fallback');
}

// Save audio configuration to config file
function saveAudioConfig() {
    try {
        const state = synth.getCurrentAudioState();
        configStore.update((config) => {
            config.audioConfig = chosenAudioConfig(state);
        });
        console.log('Audio configuration saved');
    } catch (error) {
        console.error('Error saving audio config:', error);
    }
}

setInterval(() => {
    // Drain deferred deallocations from the audio thread. The RT audio thread
    // cannot free memory itself, so it pushes old resources onto a lock-free
    // garbage queue. Call periodically from the main thread to drop them.
    synth.drainGarbage();
    // Close MIDI devices whose deferred disconnect is now safe (their patch
    // update has been applied). Backstop for when no further patch updates
    // arrive to trigger the prune inline.
    synth.pruneDisconnectedMidi();
}, 10000);

// A notice raised before the main window loads, delivered once it does, and
// whether it shows a disconnected output.
let pendingDeviceNotice: {
    notice: AudioDeviceNotice;
    disconnected: boolean;
} | null = null;
// The banner shows a disconnected output, which new settings replace.
let disconnectedNoticeShown = false;

function sendDeviceNotice(notice: AudioDeviceNotice, disconnected = false) {
    disconnectedNoticeShown = disconnected;
    if (
        mainWindow &&
        !mainWindow.isDestroyed() &&
        !mainWindow.webContents.isLoading()
    ) {
        mainWindow.webContents.send(IPC_CHANNELS.AUDIO_DEVICE_NOTICE, notice);
    } else {
        pendingDeviceNotice = { notice, disconnected };
    }
}

// The saved config is left alone: it holds the settings asked for, which the
// next launch opens and a move falls back to where its device allows them.
setInterval(() => {
    const polled = pollAudioDevices(synth, appliedPatch, patchRuns);
    if (!polled) {
        return;
    }
    if (polled.engineReset) {
        cvSent.values.clear();
    }
    const notice = audioDeviceNotice(polled.report, polled.stoppedPlayback);
    console.log('Audio devices:', notice.message);
    sendDeviceNotice(notice, polled.report.event === 'Disconnected');
}, AUDIO_DEVICE_POLL_MS);

// Workspace root state
let currentWorkspaceRoot: string | null = null;

// File watcher for config changes
let configWatcher: fs.FSWatcher | null = null;

function startConfigWatcher() {
    if (configWatcher) {
        configWatcher.close();
    }

    configStore.ensureExists();

    // Watch for config file changes
    configWatcher = configStore.watch((config) => {
        setPerformanceAspect(config.performanceAspect ?? 'free');
        lspSupervisor.updateSettings(config.prettier ?? {});
        // Send updated config to renderer
        if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send(IPC_CHANNELS.CONFIG_ON_CHANGE, config);
        }
    });
}

// Patch reconciliation state (reset when a different file/buffer is evaluated)
const appliedPatch = new AppliedPatchState();

const DEBUG_LOG =
    process.env.MODULAR_DEBUG_LOG === '1' ||
    process.env.MODULAR_DEBUG_LOG === 'true';

const PATCH_REMAP_THRESHOLD = process.env.MODULAR_PATCH_REMAP_THRESHOLD
    ? Number(process.env.MODULAR_PATCH_REMAP_THRESHOLD)
    : undefined;
const PATCH_REMAP_MARGIN = process.env.MODULAR_PATCH_REMAP_MARGIN
    ? Number(process.env.MODULAR_PATCH_REMAP_MARGIN)
    : undefined;

console.log('Patch remap debug mode:', DEBUG_LOG);

/**
 * Resolve a renderer-supplied path to an absolute path the filesystem IPC
 * handlers may touch. Absolute paths pass through (normalized): buffer
 * identity is the absolute path, and buffers that outlive a workspace switch
 * — or app-managed files like keybindings.json — must stay saveable.
 * Relative paths resolve against the current workspace and must not escape
 * it. Returns null for everything else.
 */
function validatePathInWorkspace(filePath: string): string | null {
    if (path.isAbsolute(filePath)) {
        return path.resolve(filePath);
    }
    return resolveWorkspacePath(currentWorkspaceRoot, filePath);
}

let workspaceWatcher: fs.FSWatcher | null = null;
/** Recursive watchers on the linked folders the workspace folder's own
 *  watcher cannot see, by real path, since it does not follow links. */
const linkedFolderWatchers = new Map<string, fs.FSWatcher>();
/** Watchers waiting for the missing target of a broken link, by the target's
 *  path, each on its nearest folder that exists. */
const missingTargetWatchers = new Map<string, fs.FSWatcher>();
/** The current workspace's linked folders, from its last listing. */
let workspaceLinkedFolders = new Map<string, string>();
let workspaceChangeTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Tells the renderer when files in the workspace folder change, so its
 * explorer stays current. A change arrives as a burst of events, which are
 * coalesced into one notice; hidden files and `node_modules` are ignored, as
 * the explorer does.
 */
function onWorkspaceChange(filename: string | null): void {
    if (filename?.split(/[\\/]/).some(isIgnoredName)) {
        return;
    }
    if (workspaceChangeTimer) clearTimeout(workspaceChangeTimer);
    workspaceChangeTimer = setTimeout(() => {
        workspaceChangeTimer = null;
        if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send(IPC_CHANNELS.FS_TREE_ON_CHANGE);
        }
        if (
            sessionManager.isConnected() &&
            sessionManager.getRole() === 'host'
        ) {
            void sessionManager.refreshHostWorkspace();
        }
    }, 150);
}

/** A watcher on `folder`, or null when it cannot be watched; `onError` runs
 *  when a working watch fails. */
function watchFolder(
    folder: string,
    recursive: boolean,
    onEvent: (filename: string | null) => void,
    onError: () => void,
): fs.FSWatcher | null {
    try {
        const watcher = fs.watch(folder, { recursive }, (_event, name) =>
            onEvent(name),
        );
        watcher.on('error', (error) => {
            console.warn('Stopped watching', folder, error);
            onError();
        });
        return watcher;
    } catch {
        console.warn('Failed to watch', folder);
        return null;
    }
}

function watchWorkspace(root: string | null): void {
    workspaceWatcher?.close();
    workspaceWatcher = null;
    workspaceLinkedFolders = new Map();
    syncWatchers(linkedFolderWatchers, [], watchLinkedFolder);
    syncWatchers(missingTargetWatchers, [], watchMissingTarget);
    if (!root) return;
    workspaceWatcher = watchFolder(root, true, onWorkspaceChange, () =>
        watchWorkspace(null),
    );
}

/** Keep a watcher in `watchers` for exactly the keys in `wanted`, starting
 *  missing ones with `start`. */
function syncWatchers(
    watchers: Map<string, fs.FSWatcher>,
    wanted: Iterable<string>,
    start: (key: string) => fs.FSWatcher | null,
): void {
    const keep = new Set(wanted);
    for (const [key, watcher] of watchers) {
        if (!keep.has(key)) {
            watcher.close();
            watchers.delete(key);
        }
    }
    for (const key of keep) {
        if (watchers.has(key)) continue;
        const watcher = start(key);
        if (watcher) watchers.set(key, watcher);
    }
}

function watchLinkedFolder(folder: string): fs.FSWatcher | null {
    return watchFolder(folder, true, onWorkspaceChange, () => {
        linkedFolderWatchers.get(folder)?.close();
        linkedFolderWatchers.delete(folder);
    });
}

/**
 * Watch the nearest existing folder above `target`, a broken link's target,
 * so the explorer refreshes once it appears (a drive mounted, a folder made).
 * The watch moves down as the folders above the target appear.
 */
function watchMissingTarget(target: string): fs.FSWatcher | null {
    let folder = path.dirname(target);
    while (!fs.existsSync(folder) && path.dirname(folder) !== folder) {
        folder = path.dirname(folder);
    }
    const rewatch = () => {
        missingTargetWatchers.get(target)?.close();
        missingTargetWatchers.delete(target);
        if (fs.existsSync(target)) {
            onWorkspaceChange(null);
            return;
        }
        const watcher = watchMissingTarget(target);
        if (watcher) missingTargetWatchers.set(target, watcher);
    };
    return watchFolder(folder, false, rewatch, () => {
        missingTargetWatchers.get(target)?.close();
        missingTargetWatchers.delete(target);
    });
}

/**
 * Move a file or folder. A linked folder can sit on another drive, where a
 * rename cannot reach, so the move falls back to a copy and a delete there.
 */
function moveEntry(from: string, to: string): void {
    try {
        fs.renameSync(from, to);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EXDEV') {
            throw error;
        }
        fs.cpSync(from, to, {
            errorOnExist: true,
            force: false,
            preserveTimestamps: true,
            recursive: true,
            verbatimSymlinks: true,
        });
        fs.rmSync(from, { recursive: true });
    }
}

/**
 * Type-safe IPC handler registration
 */
function registerIPCHandler<T extends keyof typeof IPC_CHANNELS>(
    channel: T,
    handler: IPCHandlers[(typeof IPC_CHANNELS)[T]],
) {
    ipcMain.handle(IPC_CHANNELS[channel], async (_event, ...args) => {
        try {
            // @ts-expect-error - TypeScript has trouble with the variadic handler signatures
            const ret = handler(...args);
            if (ret instanceof Promise) {
                return await ret;
            }
            return ret;
        } catch (error) {
            console.error(`Error in IPC handler ${channel}:`, error);
            throw error;
        }
    });
}

// Register all IPC handlers
// Note: do this instead of importing schemas in renderer to avoid hot-reloading schema changes before
// Main process has restarted with the updated native module.
registerIPCHandler('GET_SCHEMAS', () => schemas);

// Syphon window output (macOS): the action lives here, so the renderer's
// shoreline.toggleSyphon command (palette/keymap) round-trips through IPC.
registerIPCHandler('SYPHON_TOGGLE', () => toggleSyphonPublish());
registerIPCHandler('SYPHON_IS_SUPPORTED', () => SyphonBridge.supported);

function sendLanguageStatus(status: LanguageStatus) {
    if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IPC_CHANNELS.LANGUAGE_STATUS, status);
    }
}

const lspSupervisor = new LspSupervisor({
    getDeclarations: () => ({ ...buildDeclarations(schemas), schemas }),
    onStatus: sendLanguageStatus,
});
lspSupervisor.updateSettings(configStore.load().prettier ?? {});
registerIPCHandler('LANGUAGE_RETRY', () => lspSupervisor.retry());
registerIPCHandler('LANGUAGE_PATCH_CLOSED', (uri) =>
    lspSupervisor.forgetRunRecords(uri),
);

// Renderer connects directly to `shoreline-lsp` via a transferred MessagePort.
ipcMain.on(LANGUAGE_SERVER_CONNECT_CHANNEL, (event, id: string) => {
    lspSupervisor.connectClient(event.sender, id);
});

/** How often the MIDI inputs are listed, and newly plugged ones opened. */
const MIDI_INPUT_POLL_MS = 2000;
const pollMidiInputs = () => {
    synth.tryReconnectMidi();
    lspSupervisor.updateMidiInputs([
        ...synth.listMidiInputs().map(({ name }) => name),
        KEYBOARD_MIDI_DEVICE,
    ]);
};
pollMidiInputs();
setInterval(pollMidiInputs, MIDI_INPUT_POLL_MS);

/** Rebuilds of a patch update whose baseline went stale while it was prepared. */
const MAX_BASELINE_RETRIES = 2;

/** Keeps each signal read into video on one tap slot across patch updates. */
const videoTapSlots = new VideoTapSlots();

/**
 * Reconcile `patch` against the patch the engine is playing and submit it. An
 * update the engine applies while this one is prepared or in flight changes
 * what is playing, so the reconciliation is redone against it.
 */
function submitPatchUpdate(
    patch: PatchGraph,
    sourceId: string | undefined,
    trigger: QueuedTrigger | undefined,
    stamp: number,
    video: CompiledVideoShader | null = null,
    atBar?: number,
) {
    // The DSL's tap slots, which every attempt places afresh.
    const dslSlots = patch.modules
        .filter((m) => m.moduleType === '_videoTap')
        .map((m) => [m, (m.params as { slot: number }).slot] as const);
    for (let attempt = 0; ; attempt++) {
        const transport = synth.getTransportState();
        appliedPatch.resolve(transport.lastCancelledUpdateId);
        const baseline = appliedPatch.baseline(transport.lastAppliedUpdateId);
        const lastAppliedSourceId = baseline.sourceId;

        // Requirement: assume a full change when a different file/buffer is evaluated.
        const shouldReconcile =
            Boolean(sourceId) && lastAppliedSourceId === sourceId;

        // Switching playback to a different buffer (song) restarts the
        // transport from the top, applied atomically with the patch swap.
        const resetClock = isBufferSwitch(lastAppliedSourceId, sourceId);

        if (DEBUG_LOG) {
            if (!sourceId) {
                console.log(
                    '[patch-remap] no sourceId; reconciliation disabled',
                );
            } else if (!shouldReconcile) {
                console.log(
                    `[patch-remap] source changed (${lastAppliedSourceId ?? 'none'} -> ${sourceId}); reconciliation disabled`,
                );
            } else {
                console.log(
                    `[patch-remap] reconciling for sourceId=${sourceId}`,
                );
            }
        }

        const { moduleIdRemap } = reconcilePatchBySimilarity(
            patch,
            shouldReconcile ? baseline.patchGraph : null,
            {
                ambiguityMargin: PATCH_REMAP_MARGIN,
                debugLog: DEBUG_LOG
                    ? (message) => console.log(message)
                    : undefined,
                matchThreshold: PATCH_REMAP_THRESHOLD,
            },
        );

        if (DEBUG_LOG) {
            const remapCount = Object.keys(moduleIdRemap).length;
            const thresholdInfo =
                PATCH_REMAP_THRESHOLD !== undefined
                    ? PATCH_REMAP_THRESHOLD.toFixed(4)
                    : 'default';
            const marginInfo =
                PATCH_REMAP_MARGIN !== undefined
                    ? PATCH_REMAP_MARGIN.toFixed(4)
                    : 'default';
            console.log(
                `[patch-remap] summary shouldReconcile=${shouldReconcile} remaps=${remapCount} threshold=${thresholdInfo} margin=${marginInfo}`,
            );
        }

        // Send remap hints along with the desired patch; Rust will use them
        // to preserve module instances while keeping the desired ids.
        patch.moduleIdRemaps = Object.entries(moduleIdRemap).map(
            ([from, to]) => ({ from, to }),
        );

        const staleBeforeSend =
            synth.getTransportState().lastAppliedUpdateId !==
            transport.lastAppliedUpdateId;
        if (staleBeforeSend && attempt < MAX_BASELINE_RETRIES) {
            continue;
        }

        for (const [tap, slot] of dslSlots) {
            tap.params = { ...(tap.params as object), slot };
        }
        const placedVideo = videoTapSlots.assign(
            patch,
            video,
            shouldReconcile ? baseline.patchGraph : null,
            moduleIdRemap,
        );
        const { errors, updateId } = synth.updatePatch(
            patch,
            trigger,
            resetClock,
            stamp,
            atBar,
        );
        if (errors.length > 0) {
            return {
                errors,
                moduleIdRemap,
                queued: false,
                updateId,
                video: placedVideo,
            };
        }
        appliedPatch.record(patch, sourceId ?? null, updateId);

        // Another update applied while this one was sent: it, not the
        // baseline used above, is what this update replaces. This update's
        // own application does not count.
        const after = synth.getTransportState();
        const applied = after.lastAppliedUpdateId;
        const waiting = waitsForBar(trigger, resetClock, after.linkEnabled);
        const staleAfterSend =
            applied !== transport.lastAppliedUpdateId && applied !== updateId;
        if (staleAfterSend && attempt < MAX_BASELINE_RETRIES) {
            stamp = prepareRetry(synth, patch, waiting, stamp);
            continue;
        }
        return {
            errors,
            moduleIdRemap,
            queued: waiting,
            updateId,
            video: placedVideo,
        };
    }
}

function activeWorkspaceRoot(): string | null {
    if (sessionManager.isConnected()) {
        return sessionManager.getSessionWorkspaceRoot();
    }
    return currentWorkspaceRoot;
}

/** Convert an absolute or relative path inside the active workspace into a normalized relative path, or null if outside or untitled. */
function sessionRelPath(filePath: string): string | null {
    const raw = toSessionRelativePath(activeWorkspaceRoot(), filePath);
    if (!raw || isSessionUntitledPath(raw)) {
        return null;
    }
    try {
        return normalizeSessionRelPath(raw);
    } catch {
        return null;
    }
}

function isAppManagedFile(filePath: string): boolean {
    return (
        path.isAbsolute(filePath) &&
        path.resolve(filePath) === path.resolve(KEYBINDINGS_FILE)
    );
}

function fileTreeHasPath(
    entries: readonly FileTreeEntry[],
    targetRel: string,
): boolean {
    const normalized = targetRel.replace(/\\/g, '/').replace(/^\/+/, '');
    for (const entry of entries) {
        if (entry.path === normalized) {
            return true;
        }
        if (entry.children && fileTreeHasPath(entry.children, normalized)) {
            return true;
        }
    }
    return false;
}

/** Route a mutating filesystem IPC handler through the active session when applicable. */
async function runInSessionFs(
    paths: string[],
    fallbackError: string,
    op: (relPaths: string[]) => Promise<void>,
): Promise<{ success: boolean; error?: string } | null> {
    if (!sessionManager.isConnected()) {
        return null;
    }
    const rels = paths.map(sessionRelPath);
    if (rels.every((rel): rel is string => rel !== null)) {
        try {
            await op(rels);
            return { success: true };
        } catch (error) {
            return {
                error: error instanceof Error ? error.message : fallbackError,
                success: false,
            };
        }
    }
    if (
        sessionManager.getRole() === 'guest' &&
        !paths.every(isAppManagedFile)
    ) {
        return { error: 'Path outside session workspace', success: false };
    }
    return null;
}

// DSL execution in main process with direct N-API access
/** Wraps an engine load so it resolves paths against the current workspace. */
function inWavWorkspace<Args extends unknown[], T>(
    load: (path: string, ...args: Args) => T,
): (path: string, ...args: Args) => T {
    return (relative, ...args) => {
        const root = activeWorkspaceRoot();
        if (root) synth.setWavWorkspace(root);
        return load(relative, ...args);
    };
}

const loadSyx = inWavWorkspace((syxPath) => synth.loadSyx(syxPath));

const syxVoiceNames = createSyxVoiceNames((workspacePath) => {
    const root = activeWorkspaceRoot();
    return root ? path.join(root, workspacePath) : null;
}, loadSyx);

const patchRuns = new PatchRuns(() => activeWorkspaceRoot());

const slotRegistries = new Map<string, SlotRegistry>();
let activeSlotSourceKey: string | null = null;

function slotRegistryFor(sourceId: string | undefined): SlotRegistry {
    const key = sourceId ?? '__default__';
    if (activeSlotSourceKey !== null && activeSlotSourceKey !== key) {
        slotRegistries.clear();
    }
    activeSlotSourceKey = key;
    let reg = slotRegistries.get(key);
    if (!reg) {
        reg = new SlotRegistry();
        slotRegistries.set(key, reg);
    }
    return reg;
}

function clearSlotRegistries(): void {
    slotRegistries.clear();
    activeSlotSourceKey = null;
}

function buildExecutionOptions() {
    const workspaceRoot = activeWorkspaceRoot();
    return {
        inputChannels: synth.inputChannels(),
        loadDrawing: inWavWorkspace((drawingPath, blend?: boolean) =>
            synth.loadDrawing(drawingPath, blend),
        ),
        loadMediaAudio: inWavWorkspace((mediaPath) =>
            synth.loadMediaAudio(mediaPath),
        ),
        loadSyx,
        loadWav: inWavWorkspace((wavPath) => synth.loadWav(wavPath)),
        mediaExists: (relative: string) =>
            mediaFileExists(workspaceRoot, relative),
        sampleRate: synth.sampleRate(),
        workspaceRoot,
    };
}

function submitExecution(
    { atBar, sourceId, trigger, uri, version }: DslExecuteRequest,
    stamp: number,
    run: DSLExecutionResult,
): DSLExecuteResult {
    const { patch } = run;
    patch.moduleIdRemaps = [];
    const {
        errors,
        moduleIdRemap,
        queued,
        updateId,
        video: placedVideo,
    } = submitPatchUpdate(patch, sourceId, trigger, stamp, run.video, atBar);
    if (errors.length === 0) {
        updateVideoShader(placedVideo, updateId);
        if (uri !== undefined && version !== undefined) {
            lspSupervisor.updateRunRecords({
                mono: run.moduleChannels,
                outputs: run.outputResolutions,
                uri,
                version,
            });
        }
    }
    return {
        appliedPatch: patch,
        buttons: run.buttons,
        callEndLines: run.callEndLines,
        eqPanels: run.eqPanels,
        errors,
        interpolationResolutions: run.interpolationResolutions,
        keyframesPanels: run.keyframesPanels,
        moduleIdRemap,
        pianorolls: run.pianorolls,
        queued,
        sliders: run.sliders,
        sourceLocationMap: Object.fromEntries(run.sourceLocationMap),
        success: errors.length === 0,
        updateId,
        videoPreviews: run.videoPreviews,
    };
}

interface OffThreadPreparedPatch {
    baselineUpdateId: number;
    errors: ApplyPatchError[];
    moduleIdRemap: Record<string, string>;
    placedVideo: CompiledVideoShader | null;
    resetClock: boolean;
    sub: Extract<Sl2SubprogramResult, { status: 'ok' }>;
    updateId: number;
}

/**
 * Reconcile `patch` and prepare all Rust modules and `prepare_resources`
 * (FFT mipmaps, convolution spectra, resampled buffers) off the Electron main
 * thread via `synth.preparePatchAsync` so scope polling and network keepalives
 * never freeze while queuing a patch update.
 */
async function preparePatchOffThread(
    sub: Extract<Sl2SubprogramResult, { status: 'ok' }>,
    sourceId: string | undefined,
    stamp: number,
    signal: AbortSignal,
): Promise<OffThreadPreparedPatch> {
    const { patch, video } = sub.execution;
    const dslSlots = patch.modules
        .filter((m) => m.moduleType === '_videoTap')
        .map((m) => [m, (m.params as { slot: number }).slot] as const);

    for (let attempt = 0; ; attempt++) {
        if (signal.aborted) {
            throw new Error('Cancelled');
        }
        const transport = synth.getTransportState();
        appliedPatch.resolve(transport.lastCancelledUpdateId);
        const baseline = appliedPatch.baseline(transport.lastAppliedUpdateId);
        const lastAppliedSourceId = baseline.sourceId;
        const shouldReconcile =
            Boolean(sourceId) && lastAppliedSourceId === sourceId;
        const resetClock = isBufferSwitch(lastAppliedSourceId, sourceId);

        patch.moduleIdRemaps = [];
        const { moduleIdRemap } = reconcilePatchBySimilarity(
            patch,
            shouldReconcile ? baseline.patchGraph : null,
            {
                ambiguityMargin: PATCH_REMAP_MARGIN,
                debugLog: DEBUG_LOG
                    ? (message) => console.log(message)
                    : undefined,
                matchThreshold: PATCH_REMAP_THRESHOLD,
            },
        );
        patch.moduleIdRemaps = Object.entries(moduleIdRemap).map(
            ([from, to]) => ({ from, to }),
        );
        for (const [tap, slot] of dslSlots) {
            tap.params = { ...(tap.params as object), slot };
        }
        const placedVideo = videoTapSlots.assign(
            patch,
            video,
            shouldReconcile ? baseline.patchGraph : null,
            moduleIdRemap,
        );

        const { errors, updateId } = await synth.preparePatchAsync(
            patch,
            stamp,
        );
        if (signal.aborted) {
            synth.discardPreparedPatch(updateId);
            throw new Error('Cancelled');
        }
        if (errors.length > 0) {
            return {
                baselineUpdateId: transport.lastAppliedUpdateId,
                errors,
                moduleIdRemap,
                placedVideo,
                resetClock,
                sub,
                updateId,
            };
        }
        const staleAfterPrepare =
            synth.getTransportState().lastAppliedUpdateId !==
            transport.lastAppliedUpdateId;
        if (staleAfterPrepare && attempt < MAX_BASELINE_RETRIES) {
            synth.discardPreparedPatch(updateId);
            continue;
        }
        return {
            baselineUpdateId: transport.lastAppliedUpdateId,
            errors: [],
            moduleIdRemap,
            placedVideo,
            resetClock,
            sub,
            updateId,
        };
    }
}

function commitPreparedSl2Subprogram(
    request: DslExecuteRequest,
    stamp: number,
    registry: SlotRegistry,
    prepared:
        | { kind: 'prepared'; data: OffThreadPreparedPatch }
        | { kind: 'non-ok'; sub: Sl2SubprogramResult },
): DSLExecuteResult {
    if (prepared.kind === 'non-ok') {
        return commitSl2Subprogram(request, stamp, registry, prepared.sub);
    }
    const { data } = prepared;
    const { sub } = data;
    const { execution } = sub;
    const { patch } = execution;
    if (data.errors.length > 0) {
        return {
            appliedPatch: patch,
            buttons: execution.buttons,
            callEndLines: execution.callEndLines,
            eqPanels: execution.eqPanels,
            errors: data.errors,
            interpolationResolutions: execution.interpolationResolutions,
            keyframesPanels: execution.keyframesPanels,
            moduleIdRemap: data.moduleIdRemap,
            partial: sub.partial,
            pianorolls: execution.pianorolls,
            queued: false,
            sliders: execution.sliders,
            slotDiff: sub.diff,
            slotErrors: sub.slotErrors,
            slotStatuses: sub.slotStatuses,
            sourceLocationMap: Object.fromEntries(execution.sourceLocationMap),
            success: false,
            updateId: data.updateId,
            videoPreviews: execution.videoPreviews,
        };
    }
    const committed = synth.commitPreparedPatch(
        data.updateId,
        request.trigger,
        data.resetClock,
        request.atBar,
    );
    if (!committed) {
        return commitSl2Subprogram(request, stamp, registry, sub);
    }
    appliedPatch.record(patch, request.sourceId ?? null, data.updateId);
    updateVideoShader(data.placedVideo, data.updateId);
    if (request.uri !== undefined && request.version !== undefined) {
        lspSupervisor.updateRunRecords({
            mono: execution.moduleChannels,
            outputs: execution.outputResolutions,
            uri: request.uri,
            version: request.version,
        });
    }
    registry.commit(sub.nextCommitted);
    const after = synth.getTransportState();
    const queued = waitsForBar(
        request.trigger,
        data.resetClock,
        after.linkEnabled,
    );
    return {
        appliedPatch: patch,
        buttons: execution.buttons,
        callEndLines: execution.callEndLines,
        eqPanels: execution.eqPanels,
        errors: [],
        interpolationResolutions: execution.interpolationResolutions,
        keyframesPanels: execution.keyframesPanels,
        moduleIdRemap: data.moduleIdRemap,
        partial: sub.partial,
        pianorolls: execution.pianorolls,
        queued,
        sliders: execution.sliders,
        slotDiff: sub.diff,
        slotErrors: sub.slotErrors,
        slotStatuses: sub.slotStatuses,
        sourceLocationMap: Object.fromEntries(execution.sourceLocationMap),
        success: true,
        updateId: data.updateId,
        videoPreviews: execution.videoPreviews,
    };
}

function commitSl2Subprogram(
    request: DslExecuteRequest,
    stamp: number,
    registry: SlotRegistry,
    sub: Sl2SubprogramResult,
): DSLExecuteResult {
    if (sub.status === 'unavailable') {
        throw new Error(`Could not compile this patch. ${sub.reason}`);
    }
    if (sub.status === 'refused') {
        if (sub.diagnostics.length > 0) {
            throw patchRefusal(request.source, [...sub.diagnostics]);
        }
        const message =
            sub.slotErrors.map((e) => e.message).join('\n') ||
            'Patch could not run';
        throw new Error(message);
    }
    const result = submitExecution(request, stamp, sub.execution);
    if (result.success) {
        registry.commit(sub.nextCommitted);
    }
    return {
        ...result,
        partial: sub.partial,
        slotDiff: sub.diff,
        slotErrors: sub.slotErrors,
        slotStatuses: sub.slotStatuses,
    };
}

function lspSubprogramTranspiler(
    uri: string | undefined,
    signal: AbortSignal,
): Sl2SubprogramTranspiler {
    return {
        async transpile(loweredCode: string) {
            const res = await lspSupervisor.compileForRuntime(
                { preLowered: true, source: loweredCode, uri },
                signal,
            );
            if (res.status !== 'ok') {
                return res;
            }
            return {
                jsCode: res.compiled.jsCode,
                sourceMapText: res.compiled.sourceMapText,
                status: 'ok' as const,
            };
        },
    };
}

interface StagedSessionPatch {
    baselineUpdateId: number;
    bufferPath: string;
    moduleIdRemap: Record<string, string>;
    placedVideo: CompiledVideoShader | null;
    shouldReconcile: boolean;
    source: string;
    sub: Extract<Sl2SubprogramResult, { status: 'ok' }>;
    updateId: number;
}

let stagedSessionPatch: StagedSessionPatch | null = null;
let stagedSessionPrepareGen = 0;

function discardPreparedSessionPatch(): void {
    stagedSessionPrepareGen += 1;
    const prev = stagedSessionPatch;
    stagedSessionPatch = null;
    try {
        synth.discardPreparedPatch(prev?.updateId);
    } catch {
        // Ignore if engine was shut down.
    }
}

const ASSET_LOAD_TIMEOUT_RE =
    /timed out after \d+(?:\.\d+)?s, .*loading (?:WAV|SVG)/;
const MAX_DYNAMIC_ASSET_RETRIES = 8;

/**
 * Pre-decode static WAV, media-audio, and SVG asset references off the main
 * thread via libuv's worker pool before `node:vm` runs. Prevents both the 5s
 * VM timeout and main-thread event-loop stalls (which can drop Hyperswarm
 * session connections during slow cold-disk decodes).
 */
async function preloadAssetsForSource(
    source: string,
    filePath?: string,
    signal?: AbortSignal,
): Promise<void> {
    const targets = extractPreloadAssetTargets(source, filePath);
    if (targets.length === 0 || signal?.aborted) {
        return;
    }
    const root = activeWorkspaceRoot();
    if (root) {
        synth.setWavWorkspace(root);
    }
    await mapConcurrent(targets, 2, async (target) => {
        if (signal?.aborted) {
            return;
        }
        try {
            if (target.kind === 'wav') {
                await synth.preloadWav(target.path);
            } else if (target.kind === 'drawing') {
                await synth.preloadDrawing(target.path, true);
            } else if (target.kind === 'mediaAudio' && root) {
                await synth.preloadMediaAudio(target.path);
            }
        } catch {
            // Best-effort preload; missing/corrupt files surface with full
            // source locations during DSL execution.
        }
    });
}

function isAssetLoadTimeoutResult(sub: Sl2SubprogramResult): boolean {
    if (sub.status === 'unavailable') {
        return false;
    }
    return sub.slotErrors.some((e) => ASSET_LOAD_TIMEOUT_RE.test(e.message));
}

async function executeSl2WithAssetPreload(
    source: string,
    uri: string | undefined,
    signal: AbortSignal,
    runOnce: () => Promise<Sl2SubprogramResult>,
): Promise<Sl2SubprogramResult> {
    await preloadAssetsForSource(source, uri, signal);
    if (signal.aborted) {
        throw new Error('Cancelled');
    }
    for (let attempt = 0; ; attempt++) {
        const wavCountBefore = synth.getWavCacheSnapshot().length;
        const sub = await runOnce();
        if (
            attempt < MAX_DYNAMIC_ASSET_RETRIES &&
            !signal.aborted &&
            isAssetLoadTimeoutResult(sub) &&
            synth.getWavCacheSnapshot().length > wavCountBefore
        ) {
            // Dynamic asset path finished decoding and is now cached; yield to
            // the event loop so network keepalives drain, then continue.
            await new Promise<void>((resolve) => setImmediate(resolve));
            continue;
        }
        return sub;
    }
}

async function prepareSessionPatch(
    bufferPath: string,
    source: string,
    signal: AbortSignal,
): Promise<void> {
    const gen = ++stagedSessionPrepareGen;
    const prev = stagedSessionPatch;
    stagedSessionPatch = null;
    try {
        synth.discardPreparedPatch(prev?.updateId);
    } catch {
        // Ignore if engine was shut down.
    }
    if (signal.aborted) {
        return;
    }

    const stamp = synth.beginPatchUpdate();
    const root = activeWorkspaceRoot();
    const uri =
        root && !isSessionUntitledPath(bufferPath)
            ? pathToFileURL(path.join(root, bufferPath)).href
            : undefined;
    const sessionSourceKey = fromSessionRelativePath(root, bufferPath);
    const existingReg = sessionSourceKey
        ? slotRegistries.get(sessionSourceKey)
        : undefined;
    const sub = await executeSl2WithAssetPreload(source, uri, signal, () => {
        const cloneReg = new SlotRegistry();
        if (existingReg) {
            cloneReg.commit(new Map(existingReg.snapshots));
        }
        return executeSl2Subprograms(
            source,
            schemas,
            cloneReg,
            lspSubprogramTranspiler(uri, signal),
            {
                ...buildExecutionOptions(),
                autoCommit: false,
                validatePatch: validatePatchGraph,
            },
        );
    });
    if (signal.aborted || gen !== stagedSessionPrepareGen) {
        return;
    }
    if (sub.status === 'unavailable') {
        throw new Error(`Could not compile this patch. ${sub.reason}`);
    }
    if (sub.status === 'refused') {
        if (sub.diagnostics.length > 0) {
            throw patchRefusal(source, [...sub.diagnostics]);
        }
        throw new Error(
            sub.slotErrors.map((e) => e.message).join('\n') ||
                'Patch could not run',
        );
    }

    const transport = synth.getTransportState();
    appliedPatch.resolve(transport.lastCancelledUpdateId);
    const baseline = appliedPatch.baseline(transport.lastAppliedUpdateId);
    const lastRel = toSessionRelativePath(
        activeWorkspaceRoot(),
        baseline.sourceId,
    );
    const shouldReconcile =
        lastRel !== null &&
        lastRel === bufferPath &&
        baseline.patchGraph !== null;

    const { patch } = sub.execution;
    patch.moduleIdRemaps = [];
    const { moduleIdRemap } = reconcilePatchBySimilarity(
        patch,
        shouldReconcile ? baseline.patchGraph : null,
        {
            ambiguityMargin: PATCH_REMAP_MARGIN,
            debugLog: DEBUG_LOG ? (msg) => console.log(msg) : undefined,
            matchThreshold: PATCH_REMAP_THRESHOLD,
        },
    );
    patch.moduleIdRemaps = Object.entries(moduleIdRemap).map(([from, to]) => ({
        from,
        to,
    }));
    const placedVideo = videoTapSlots.assign(
        patch,
        sub.execution.video,
        shouldReconcile ? baseline.patchGraph : null,
        moduleIdRemap,
    );
    if (signal.aborted || gen !== stagedSessionPrepareGen) {
        return;
    }

    const { errors, updateId } = await synth.preparePatchAsync(patch, stamp);
    if (errors.length > 0) {
        throw new Error(
            errors.map((e) => e.message).join('\n') ||
                'Patch preparation failed',
        );
    }
    if (signal.aborted || gen !== stagedSessionPrepareGen) {
        synth.discardPreparedPatch(updateId);
        return;
    }

    stagedSessionPatch = {
        baselineUpdateId: transport.lastAppliedUpdateId,
        bufferPath,
        moduleIdRemap,
        placedVideo,
        shouldReconcile,
        source,
        sub,
        updateId,
    };
}

function tryCommitStagedSessionPatch(
    request: DslExecuteRequest,
    registry: SlotRegistry,
): DSLExecuteResult | null {
    const staged = stagedSessionPatch;
    if (!staged) {
        return null;
    }
    stagedSessionPatch = null;
    if (staged.source !== request.source) {
        synth.discardPreparedPatch(staged.updateId);
        return null;
    }
    const transport = synth.getTransportState();
    appliedPatch.resolve(transport.lastCancelledUpdateId);
    const baseline = appliedPatch.baseline(transport.lastAppliedUpdateId);
    const lastAppliedSourceId = baseline.sourceId;
    const shouldReconcile =
        Boolean(request.sourceId) && lastAppliedSourceId === request.sourceId;
    const resetClock = isBufferSwitch(lastAppliedSourceId, request.sourceId);
    if (
        transport.lastAppliedUpdateId !== staged.baselineUpdateId ||
        shouldReconcile !== staged.shouldReconcile
    ) {
        synth.discardPreparedPatch(staged.updateId);
        return null;
    }
    const committed = synth.commitPreparedPatch(
        staged.updateId,
        request.trigger,
        resetClock,
        request.atBar,
    );
    if (!committed) {
        return null;
    }

    const { execution } = staged.sub;
    const { patch } = execution;
    appliedPatch.record(patch, request.sourceId ?? null, staged.updateId);
    updateVideoShader(staged.placedVideo, staged.updateId);
    if (request.uri !== undefined && request.version !== undefined) {
        lspSupervisor.updateRunRecords({
            mono: execution.moduleChannels,
            outputs: execution.outputResolutions,
            uri: request.uri,
            version: request.version,
        });
    }
    registry.commit(staged.sub.nextCommitted);
    if (
        request.editorSource !== undefined &&
        request.editorSource !== request.source
    ) {
        staged.sub.remapForEditor(request.editorSource);
    }
    const after = synth.getTransportState();
    const queued = waitsForBar(request.trigger, resetClock, after.linkEnabled);
    return {
        appliedPatch: patch,
        buttons: execution.buttons,
        callEndLines: execution.callEndLines,
        eqPanels: execution.eqPanels,
        errors: [],
        interpolationResolutions: execution.interpolationResolutions,
        keyframesPanels: execution.keyframesPanels,
        moduleIdRemap: staged.moduleIdRemap,
        partial: staged.sub.partial,
        pianorolls: execution.pianorolls,
        queued,
        sliders: execution.sliders,
        slotDiff: staged.sub.diff,
        slotErrors: staged.sub.slotErrors,
        slotStatuses: staged.sub.slotStatuses,
        sourceLocationMap: Object.fromEntries(execution.sourceLocationMap),
        success: true,
        updateId: staged.updateId,
        videoPreviews: execution.videoPreviews,
    };
}

registerIPCHandler('DSL_EXECUTE', async (request) => {
    const { editorSource, source, sourceId, targetSlotIds, trigger, uri } =
        request;
    const registry = slotRegistryFor(sourceId);
    // Fast path for Phase 2 of a 2-phase session commit: the exact source was
    // already compiled, decoded, and prepared in Rust during Phase 1, so commit
    // in sub-millisecond time without re-compiling or blocking the start bar.
    const stagedCommit = tryCommitStagedSessionPatch(request, registry);
    if (stagedCommit) {
        patchRuns.cancel();
        return stagedCommit;
    }
    // Taken before compiling: the engine applies every control edit made after
    // this point over the compiled patch, so a control moved while the patch
    // compiles keeps its new value.
    const stamp = synth.beginPatchUpdate();
    try {
        const result = await patchRuns.run(
            isQueued(trigger),
            async (signal) => {
                if (
                    sessionManager.isConnected() &&
                    sessionManager.getRole() === 'guest'
                ) {
                    await sessionManager.ensureAssetsForSource(source, uri);
                    if (signal.aborted) {
                        throw new Error('Cancelled');
                    }
                }
                const sub = await executeSl2WithAssetPreload(
                    source,
                    uri,
                    signal,
                    () =>
                        executeSl2Subprograms(
                            source,
                            schemas,
                            registry,
                            lspSubprogramTranspiler(uri, signal),
                            {
                                ...buildExecutionOptions(),
                                autoCommit: false,
                                editorSource,
                                targetSlotIds: targetSlotIds
                                    ? new Set(targetSlotIds)
                                    : undefined,
                                validatePatch: validatePatchGraph,
                            },
                        ),
                );
                if (sub.status !== 'ok') {
                    return { kind: 'non-ok' as const, sub };
                }
                const data = await preparePatchOffThread(
                    sub,
                    sourceId,
                    stamp,
                    signal,
                );
                return { data, kind: 'prepared' as const };
            },
            (prepared) =>
                commitPreparedSl2Subprogram(request, stamp, registry, prepared),
        );
        return result ?? { cancelled: true, success: false };
    } catch (error) {
        return {
            errorMessage:
                error instanceof Error ? error.message : String(error),
            success: false,
        };
    }
});

registerIPCHandler('VIDEO_GET_SHADER', () => getVideoShader());
setVideoTapSource({
    read: (tap, since) => synth.getVideoTapChunk(tap, since),
    sampleRate: () => synth.sampleRate(),
    isStopped: () => synth.isStopped(),
    updates: () => {
        const { lastAppliedUpdateId, lastCancelledUpdateId } =
            synth.getTransportState();
        return {
            applied: lastAppliedUpdateId,
            cancelled: lastCancelledUpdateId,
        };
    },
});

setVideoTarget(() =>
    mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents : null,
);

registerIPCHandler('VIDEO_PULL', (restart) => pullVideo(restart));
registerIPCHandler('VIDEO_REQUEST_CAMERA', () => requestCameraAccess());
registerIPCHandler('VIDEO_SCREEN_SOURCE', (display) => screenSource(display));

/**
 * The value each video-driven signal holds, so a frame that repeats it
 * constructs no module. Applying a patch update or rebuilding the audio streams
 * rebuilds the signals at their initial values, which empties the record.
 */
const cvSent = { updateId: -1, values: new Map<string, number>() };

// Region averages and video playheads from the video renderer drive audio signals.
registerIPCHandler('VIDEO_CV_VALUES', (values, updateId) => {
    const applied = synth.getTransportState().lastAppliedUpdateId;
    if (!isLiveVideoUpdate(updateId, applied)) return;
    if (applied !== cvSent.updateId) {
        cvSent.updateId = applied;
        cvSent.values.clear();
    }
    for (const { id, kind, value } of values) {
        if (cvSent.values.get(id) === value) continue;
        try {
            if (kind === 'playhead') {
                synth.setModuleParam(id, '_videoPlayhead', setValue(value));
            } else {
                synth.setModuleParam(id, '$signal', setValue(value));
            }
            cvSent.values.set(id, value);
        } catch {
            // Skip a module that was removed by a concurrent patch swap.
        }
    }
});

registerIPCHandler('VIDEO_SET_OUTPUT_OPEN', (open) => {
    performanceOutputOpen = open;
    applySyphonRenderTuning();
});

registerIPCHandler('SYNTH_GET_SAMPLE_RATE', () => synth.sampleRate());

registerIPCHandler('SYNTH_GET_CHANNELS', () => synth.channels());

registerIPCHandler('SYNTH_GET_SCOPES', () => synth.getScopes());

registerIPCHandler('SYNTH_UPDATE_SCOPE', (keys, update) => {
    const timebase = update.timebase;
    synth.updateScope(keys, {
        clearTriggerSource: update.triggerSource === null ? true : undefined,
        timebaseDivision: typeof timebase === 'string' ? timebase : undefined,
        timebaseMs: typeof timebase === 'number' ? timebase : undefined,
        triggerMode: update.triggerMode,
        triggerSource: update.triggerSource ?? undefined,
        triggerThreshold: update.triggerThreshold,
    });
});

registerIPCHandler('SYNTH_AUTO_SCALE_SCOPE', (keys) =>
    synth.autoScaleScope(keys),
);

registerIPCHandler('SYNTH_GET_VU_METERS', () => synth.getVuMeters());

registerIPCHandler('SYNTH_GET_MODULE_STATES', () => synth.getModuleStates());

registerIPCHandler('SYNTH_GET_MODULE_PARAMS', (moduleIds) =>
    synth.getModuleParams(moduleIds),
);

registerIPCHandler('SYNTH_START_RECORDING', (filePath) =>
    synth.startRecording(filePath),
);

registerIPCHandler('SYNTH_STOP_RECORDING', () => {
    const result = synth.stopRecording();
    // A nonzero drop count means the disk writer fell behind and the file is
    // shorter than the live take — warn rather than let the recording read
    // as an unqualified success.
    if (result && result.droppedSamples > 0) {
        void dialog.showMessageBox({
            detail:
                `${result.droppedSamples} samples were lost because the disk ` +
                `could not keep up. The file at ${result.path} has gaps.`,
            message: 'Recording dropped samples',
            type: 'warning',
        });
    }
    return result;
});

registerIPCHandler('SYNTH_IS_RECORDING', () => synth.isRecording());

registerIPCHandler('SYNTH_GET_HEALTH', () => synth.getHealth());

registerIPCHandler('SYNTH_GET_MODULE_PROFILE', () => synth.getModuleProfile());

registerIPCHandler('SYNTH_SET_MODULE_PROFILING_ENABLED', (enabled: boolean) => {
    synth.setModuleProfilingEnabled(enabled);
});

registerIPCHandler('SYNTH_SET_MODULE_PROFILING_SAMPLE_RATE', (rate: number) => {
    synth.setModuleProfilingSampleRate(rate);
});

registerIPCHandler('SYNTH_STOP', () => {
    patchRuns.cancel();
    discardPreparedSessionPatch();
    synth.stop();
    appliedPatch.clear();
    clearSlotRegistries();
});

registerIPCHandler('SYNTH_CANCEL_QUEUED_UPDATE', () => {
    patchRuns.cancelQueued();
    synth.cancelQueuedUpdate();
});

registerIPCHandler('SYNTH_IS_STOPPED', () => synth.isStopped());

registerIPCHandler('SYNTH_SET_MODULE_PARAM', (moduleId, moduleType, ops) => {
    // The engine applies this edit again over a patch that is still
    // compiling. Only the video shader, which is built from that patch's
    // source, needs the value set again once that patch starts playing.
    synth.setModuleParam(moduleId, moduleType, ops);
    const value = editedValue(ops);
    if (value !== undefined) {
        patchRuns.change(() => setVideoControl(moduleId, value));
    }
});

registerIPCHandler('SYNTH_GET_TRANSPORT_STATE', () =>
    synth.getTransportState(),
);

registerIPCHandler('SYNTH_ENABLE_LINK', (enabled: boolean) => {
    if (enabled && sessionManager.getSnapshot().status !== 'disconnected') {
        return;
    }
    synth.enableLink(enabled);
});

registerIPCHandler('SYNTH_IS_AUDIO_THREAD_PANICKED', () =>
    synth.isAudioThreadPanicked(),
);

registerIPCHandler('SYNTH_RESTART_AUDIO', () => {
    synth.restartAudio();
    cvSent.values.clear();
});

registerIPCHandler('SYNTH_PANIC_LOG_DIR', () => synth.panicLogDir());

registerIPCHandler('SHELL_OPEN_PATH', async (targetPath: string) => {
    // Ensure the directory exists before opening — the panic log dir is
    // created lazily by the panic hook, so it may not exist before a crash.
    try {
        await fsPromises.mkdir(targetPath, { recursive: true });
    } catch {
        /* mkdir is best-effort — fall through to openPath which surfaces a
           readable error string if the path is still unreachable */
    }
    return shell.openPath(targetPath);
});

// Audio device operations
registerIPCHandler('AUDIO_REFRESH_DEVICE_CACHE', (rescanJack?: boolean) => {
    synth.refreshDeviceCache(rescanJack);
});

registerIPCHandler('AUDIO_GET_DEVICE_CACHE', () => synth.getDeviceCache());

registerIPCHandler('AUDIO_GET_CURRENT_STATE', () =>
    synth.getCurrentAudioState(),
);

registerIPCHandler(
    'AUDIO_RECREATE_STREAMS',
    (
        outputDeviceId: string | null,
        sampleRate: number,
        bufferSize: number | null,
        inputDeviceId: string | null,
        hostId: string | null,
    ) => {
        const wasPlaying = !synth.isStopped();
        const change = synth.recreateStreams(
            outputDeviceId ?? undefined,
            sampleRate,
            bufferSize ?? undefined,
            inputDeviceId ?? undefined,
            hostId ?? undefined,
        );
        // A new sample rate or buffer size starts an empty engine; otherwise
        // the patch plays on with everything already sent to it.
        if (change.engineReset) {
            appliedPatch.clear();
            clearSlotRegistries();
            cvSent.values.clear();
        }
        const state = synth.getCurrentAudioState();
        const notice = appliedSettingsNotice(
            change,
            change.engineReset && wasPlaying,
            state.outputDeviceName,
            disconnectedNoticeShown,
        );
        if (notice) {
            sendDeviceNotice(notice);
        }
        fallbackWarnings.report(state.fallbackWarning);
        saveAudioConfig();
        return change;
    },
);

registerIPCHandler('AUDIO_GET_INPUT_CHANNELS', () => synth.inputChannels());

// MIDI device operations
registerIPCHandler('MIDI_GET_INPUT', () => synth.getMidiInputName());

registerIPCHandler('MIDI_SET_INPUT', (portName: string | null) => {
    synth.setMidiInput(portName ?? undefined);
});

registerIPCHandler('MIDI_KEYBOARD_NOTE', (note: number, velocity: number) =>
    synth.sendKeyboardNote(note, velocity),
);

registerIPCHandler('SHOW_CONTEXT_MENU', (options: ContextMenuOptions) => {
    // We import Menu, MenuItem dynamically or assume they are available if imported at top
    // Since imports are top-level, we can use them.
    const menu = new Menu();
    const webContents = BrowserWindow.getAllWindows()[0]?.webContents;

    if (!webContents) {
        return;
    }

    if (options.type === 'untitled') {
        menu.append(
            new MenuItem({
                click: () =>
                    webContents.send(IPC_CHANNELS.ON_CONTEXT_MENU_COMMAND, {
                        command: 'save',
                        bufferId: options.bufferId,
                    }),
                label: 'Save',
            }),
        );
    } else if (options.type === 'file' || options.type === 'directory') {
        const filePath = options.path;

        if (options.type === 'file') {
            if (options.isOpenBuffer) {
                menu.append(
                    new MenuItem({
                        click: () =>
                            webContents.send(
                                IPC_CHANNELS.ON_CONTEXT_MENU_COMMAND,
                                { command: 'save', bufferId: options.bufferId },
                            ),
                        label: 'Save',
                    }),
                );
                menu.append(new MenuItem({ type: 'separator' }));
            }
        }

        if (
            options.type === 'file' &&
            (options.assetKind === 'image' || options.assetKind === 'video')
        ) {
            menu.append(
                new MenuItem({
                    click: () =>
                        webContents.send(IPC_CHANNELS.ON_CONTEXT_MENU_COMMAND, {
                            command: 'trace',
                            path: options.path,
                        }),
                    label: 'Trace to SVG...',
                }),
            );
            menu.append(new MenuItem({ type: 'separator' }));
        }

        menu.append(
            new MenuItem({
                click: () =>
                    webContents.send(IPC_CHANNELS.ON_CONTEXT_MENU_COMMAND, {
                        command: 'rename',
                        path: options.path,
                        bufferId: options.bufferId,
                    }),
                label: 'Rename...',
            }),
        );

        menu.append(
            new MenuItem({
                click: () =>
                    webContents.send(IPC_CHANNELS.ON_CONTEXT_MENU_COMMAND, {
                        command: 'delete',
                        path: options.path,
                        bufferId: options.bufferId,
                    }),
                label: 'Delete',
            }),
        );

        menu.append(new MenuItem({ type: 'separator' }));
        menu.append(
            new MenuItem({
                click: () => {
                    if (filePath) {
                        const absPath = path.isAbsolute(filePath)
                            ? path.resolve(filePath)
                            : resolveWorkspacePath(
                                  activeWorkspaceRoot(),
                                  filePath,
                              );
                        if (absPath) shell.showItemInFolder(absPath);
                    }
                },
                label: 'Reveal in Finder/Explorer',
            }),
        );
    } else if (options.type === 'editor') {
        // Materialize the renderer-built descriptors, recursing into submenus.
        const buildEditorItems = (
            items: EditorContextMenuOptions['items'],
        ): Menu => {
            const target = new Menu();
            for (const item of items) {
                if (item === null) {
                    target.append(new MenuItem({ type: 'separator' }));
                } else if (item.kind === 'role') {
                    // Native clipboard: the OS acts on the focused editor.
                    target.append(new MenuItem({ role: item.role }));
                } else if (item.kind === 'submenu') {
                    target.append(
                        new MenuItem({
                            label: item.label,
                            submenu: buildEditorItems(item.items),
                        }),
                    );
                } else {
                    target.append(
                        new MenuItem({
                            label: item.label,
                            enabled: item.enabled,
                            // Display-only: dispatch is handled in the renderer
                            // (tinykeys / Monaco), so do not register a global.
                            accelerator: item.accelerator,
                            registerAccelerator: false,
                            click: () =>
                                webContents.send(
                                    IPC_CHANNELS.ON_CONTEXT_MENU_COMMAND,
                                    {
                                        command: options.target,
                                        commandId: item.commandId,
                                    },
                                ),
                        }),
                    );
                }
            }
            return target;
        };
        for (const child of buildEditorItems(options.items).items) {
            menu.append(child);
        }
    }

    menu.popup();
});

// Filesystem IPC handlers
// @ts-expect-error - async handler returns Promise
registerIPCHandler('FS_SELECT_WORKSPACE', async () => {
    const properties: Electron.OpenDialogOptions['properties'] = [
        'openDirectory',
    ];

    // Add 'createDirectory' for macOS or 'promptToCreate' for Windows if needed
    if (process.platform === 'darwin') {
        properties.push('createDirectory'); // Allows creating new directories from the dialog on macOS
    } else if (process.platform === 'win32') {
        // Note: promptToCreate on Windows prompts for creation if the path doesn't exist,
        // But doesn't handle the actual creation, which must be done by your app.
        properties.push('promptToCreate');
    }
    const result = await dialog.showOpenDialog({
        properties,
    });

    if (result.canceled || result.filePaths.length === 0) {
        return null;
    }

    if (sessionManager.isActive()) {
        await sessionManager.leaveSession();
    }

    const workspaceRoot = result.filePaths[0];
    currentWorkspaceRoot = workspaceRoot;
    console.log('Workspace selected:', workspaceRoot);
    watchWorkspace(workspaceRoot);
    if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IPC_CHANNELS.FS_TREE_ON_CHANGE);
    }

    // Save to config (load-merge-save to preserve other settings)
    configStore.update((config) => {
        config.lastOpenedFolder = workspaceRoot;
    });

    return { path: workspaceRoot };
});

registerIPCHandler('FS_GET_WORKSPACE', () => {
    const root = activeWorkspaceRoot();
    return root ? { path: root } : null;
});

let assetsPush: ReturnType<typeof setImmediate> | null = null;

/** Sends the language server the assets in a listing of the workspace, once
 *  the listing has been answered. A newer listing replaces one still waiting. */
function pushWorkspaceAssets(entries: readonly FileTreeEntry[]) {
    if (assetsPush) clearImmediate(assetsPush);
    assetsPush = setImmediate(() => {
        assetsPush = null;
        lspSupervisor.updateAssets(workspaceAssets(entries, syxVoiceNames));
    });
}

registerIPCHandler('FS_LIST_FILES', () => {
    if (sessionManager.isConnected() && sessionManager.getRole() === 'guest') {
        const entries = sessionManager.getSnapshot().fileTree;
        pushWorkspaceAssets(entries);
        return entries;
    }
    if (!currentWorkspaceRoot) {
        pushWorkspaceAssets([]);
        return [];
    }
    const tree = readWorkspaceTree(currentWorkspaceRoot);
    workspaceLinkedFolders = tree.linkedFolders;
    syncWatchers(
        linkedFolderWatchers,
        tree.unwatchedFolders,
        watchLinkedFolder,
    );
    syncWatchers(
        missingTargetWatchers,
        tree.missingTargets,
        watchMissingTarget,
    );
    pushWorkspaceAssets(tree.entries);
    return tree.entries;
});

// Patch files carry an invisible version-stamp block at the top; strip it so
// the editor only ever sees the user's own source.
function readEditorContent(absolutePath: string): string {
    const content = fs.readFileSync(absolutePath, 'utf-8');
    return isPatchPath(absolutePath)
        ? stripPatchVersionStamp(content)
        : content;
}

// Files open in editor buffers. Main sends their content on every change and
// the renderer decides, by comparing content, whether it was an external edit.
// Change events carry the path exactly as the renderer sent it, since the
// renderer matches buffers by string equality.
const watchedPathSpellings = new Map<string, string>();
const openFileWatcher = createOpenFileWatcher((absolutePath) => {
    const filePath = watchedPathSpellings.get(absolutePath);
    if (filePath === undefined) {
        return;
    }
    let content: string;
    try {
        content = readEditorContent(absolutePath);
    } catch {
        // Deleted or unreadable: the buffer keeps its content.
        return;
    }
    if (sessionManager.isConnected() && sessionManager.getRole() === 'host') {
        const rel = sessionRelPath(filePath) ?? sessionRelPath(absolutePath);
        if (rel) {
            let realPath: string | null = null;
            try {
                realPath = fs.realpathSync(absolutePath);
            } catch {
                // Ignore if path vanished mid-read.
            }
            const isOwnWrite =
                content === lastWrittenContent.get(absolutePath) ||
                (realPath !== null &&
                    content === lastWrittenContent.get(realPath));
            if (!isOwnWrite) {
                sessionManager.syncHostFileFromDisk(rel, content);
            }
            // During a Host session, disk changes flow exclusively through Yjs
            // so Monaco never applies a duplicate `setValue` + CRDT edit.
            return;
        }
    }
    if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IPC_CHANNELS.FS_ON_FILE_CHANGED, {
            content,
            filePath,
        });
    }
});

registerIPCHandler('FS_WATCH_OPEN_FILES', (filePaths) => {
    watchedPathSpellings.clear();
    if (sessionManager.isConnected() && sessionManager.getRole() === 'guest') {
        openFileWatcher.setFiles([]);
        return;
    }
    for (const filePath of filePaths) {
        const absolutePath = validatePathInWorkspace(filePath);
        if (absolutePath) {
            watchedPathSpellings.set(absolutePath, filePath);
            // A link to a file elsewhere: another program saves the target,
            // in a folder the link's own folder watch never sees.
            try {
                const real = fs.realpathSync(absolutePath);
                if (!watchedPathSpellings.has(real)) {
                    watchedPathSpellings.set(real, filePath);
                }
            } catch {
                // Missing for now: the link's folder watch reports it later.
            }
        }
    }
    openFileWatcher.setFiles([...watchedPathSpellings.keys()]);
});

/** Content this process last wrote to each file, as the editor sees it. */
const lastWrittenContent = new Map<string, string>();

// @ts-expect-error - async when reading via an active multiplayer session
registerIPCHandler('FS_READ_FILE', async (relativePath) => {
    if (sessionManager.isConnected()) {
        const rel = sessionRelPath(relativePath);
        if (rel) {
            const opened = await sessionManager.openFile(rel);
            return opened.content;
        }
        if (
            sessionManager.getRole() === 'guest' &&
            !isAppManagedFile(relativePath)
        ) {
            throw new Error(`Path outside session workspace: ${relativePath}`);
        }
    }
    const absolutePath = validatePathInWorkspace(relativePath);
    if (!absolutePath) {
        throw new Error('Invalid file path or no workspace selected');
    }

    try {
        return readEditorContent(absolutePath);
    } catch (error) {
        console.error('Error reading file:', error);
        throw new Error(`Failed to read file: ${relativePath}`, {
            cause: error,
        });
    }
});

registerIPCHandler(
    'FS_WRITE_FILE',
    // @ts-expect-error - async when writing via an active multiplayer session
    async (relativePath, content, expectedDiskContent) => {
        const sessionResult = await runInSessionFs(
            [relativePath],
            `Failed to save file: ${relativePath}`,
            async ([rel]) => {
                // Save As / untitled save passes `expectedDiskContent === undefined`
                // and must write `content` (e.g. saving an untitled buffer over a
                // new or existing path). Normal Cmd+S on an open collaborative doc
                // saves Host's authoritative merged Yjs state so in-flight peer
                // edits are never clobbered.
                if (
                    expectedDiskContent === undefined ||
                    sessionManager.getDocContent(rel) === null
                ) {
                    await sessionManager.writeFileContent(rel, content);
                } else {
                    await sessionManager.saveFile(rel);
                }
            },
        );
        if (sessionResult) {
            return sessionResult;
        }
        const absolutePath = validatePathInWorkspace(relativePath);
        if (!absolutePath) {
            return {
                error: 'Invalid file path or no workspace selected',
                success: false,
            };
        }

        // The check and the write run synchronously together, so no other write
        // from this process can land between them. A missing file is not a
        // conflict: saving recreates it. The file still holding this app's own
        // last write is not a conflict either: a save sent while an earlier
        // save of the same buffer was in flight expects the older content.
        if (expectedDiskContent !== undefined && fs.existsSync(absolutePath)) {
            try {
                const onDisk = readEditorContent(absolutePath);
                if (
                    onDisk !== expectedDiskContent &&
                    onDisk !== content &&
                    onDisk !== lastWrittenContent.get(absolutePath)
                ) {
                    return { conflict: true, success: false };
                }
            } catch (error) {
                console.error('Error reading file before write:', error);
                return {
                    error: `Failed to read file: ${relativePath}`,
                    success: false,
                };
            }
        }

        try {
            // Ensure directory exists
            const dir = path.dirname(absolutePath);
            if (!fs.existsSync(dir)) {
                fs.mkdirSync(dir, { recursive: true });
            }

            // Record the app version that last wrote this patch as an invisible
            // block at the top of the file (stripped again on read).
            const toWrite = isPatchPath(absolutePath)
                ? stampPatchVersionSource(content, app.getVersion())
                : content;

            fs.writeFileSync(absolutePath, toWrite, 'utf-8');
            lastWrittenContent.set(absolutePath, content);
            return { success: true };
        } catch (error) {
            console.error('Error writing file:', error);
            return {
                error: `Failed to write file: ${relativePath}`,
                success: false,
            };
        }
    },
);

// @ts-expect-error - async when renaming via an active multiplayer session
registerIPCHandler('FS_RENAME_FILE', async (oldPath, newPath) => {
    const sessionResult = await runInSessionFs(
        [oldPath, newPath],
        `Failed to rename file: ${oldPath}`,
        async ([oldRel, newRel]) => {
            await sessionManager.renamePath(oldRel, newRel);
        },
    );
    if (sessionResult) {
        return sessionResult;
    }
    const oldAbsolutePath = validatePathInWorkspace(oldPath);
    const newAbsolutePath = validatePathInWorkspace(newPath);

    if (!oldAbsolutePath || !newAbsolutePath) {
        return {
            error: 'Invalid file path or no workspace selected',
            success: false,
        };
    }

    try {
        // Ensure target directory exists
        const dir = path.dirname(newAbsolutePath);
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }

        // Check for collision
        if (fs.existsSync(newAbsolutePath)) {
            // Check if it's the same file (e.g. case-only rename on case-insensitive FS)
            try {
                const oldStat = fs.statSync(oldAbsolutePath);
                const newStat = fs.statSync(newAbsolutePath);
                // If inodes coincide, it's the same file, so allow rename (case change)
                if (oldStat.ino !== newStat.ino) {
                    return {
                        error: 'A file with that name already exists.',
                        success: false,
                    };
                }
            } catch {
                // If we can't verify, be safe and prevent overwrite
                return {
                    error: 'A file with that name already exists.',
                    success: false,
                };
            }
        }

        moveEntry(oldAbsolutePath, newAbsolutePath);
        return { success: true };
    } catch (error) {
        console.error('Error renaming file:', error);
        return { error: `Failed to rename file: ${oldPath}`, success: false };
    }
});

registerIPCHandler('TRACE_OPEN', openTraceSession);
registerIPCHandler('TRACE_RENDER', renderTrace);
registerIPCHandler('TRACE_CLOSE', closeTraceSession);
registerIPCHandler('TRACE_FRAME', traceFrame);

registerIPCHandler('FS_DELETE_FILE', async (filePath) => {
    const sessionResult = await runInSessionFs(
        [filePath],
        `Failed to delete: ${filePath}`,
        async ([rel]) => {
            await sessionManager.deletePath(rel);
        },
    );
    if (sessionResult) {
        return sessionResult;
    }
    const absolutePath = validatePathInWorkspace(filePath);
    if (!absolutePath) {
        return {
            error: 'Invalid file path or no workspace selected',
            success: false,
        };
    }

    try {
        await shell.trashItem(absolutePath);
        return { success: true };
    } catch (error) {
        console.error('Error deleting file:', error);
        return { error: `Failed to delete: ${filePath}`, success: false };
    }
});

// @ts-expect-error - async when moving via an active multiplayer session
registerIPCHandler('FS_MOVE_FILE', async (sourcePath, destPath) => {
    const sessionResult = await runInSessionFs(
        [sourcePath, destPath],
        `Failed to move file: ${sourcePath}`,
        async ([srcRel, dstRel]) => {
            await sessionManager.renamePath(srcRel, dstRel);
        },
    );
    if (sessionResult) {
        return sessionResult;
    }
    const sourceAbsolutePath = validatePathInWorkspace(sourcePath);
    const destAbsolutePath = validatePathInWorkspace(destPath);

    if (!sourceAbsolutePath || !destAbsolutePath) {
        return {
            error: 'Invalid file path or no workspace selected',
            success: false,
        };
    }

    try {
        // Ensure target directory exists
        const dir = path.dirname(destAbsolutePath);
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }

        moveEntry(sourceAbsolutePath, destAbsolutePath);
        return { success: true };
    } catch (error) {
        console.error('Error moving file:', error);
        return { error: `Failed to move file: ${sourcePath}`, success: false };
    }
});

// @ts-expect-error - async when creating folder via an active multiplayer session
registerIPCHandler('FS_CREATE_FOLDER', async (relativePath) => {
    const sessionResult = await runInSessionFs(
        [relativePath],
        `Failed to create folder: ${relativePath}`,
        async ([rel]) => {
            await sessionManager.createFolder(rel);
        },
    );
    if (sessionResult) {
        return sessionResult;
    }
    const absolutePath = validatePathInWorkspace(relativePath);
    if (!absolutePath) {
        return {
            error: 'Invalid folder path or no workspace selected',
            success: false,
        };
    }

    try {
        fs.mkdirSync(absolutePath, { recursive: true });
        return { success: true };
    } catch (error) {
        console.error('Error creating folder:', error);
        return {
            error: `Failed to create folder: ${relativePath}`,
            success: false,
        };
    }
});

// @ts-expect-error - async handler returns Promise
registerIPCHandler('FS_SHOW_SAVE_DIALOG', async (defaultPath?: string) => {
    // The dialog hands back workspace-relative paths, which the renderer
    // resolves against the workspace root — so only in-workspace locations
    // round-trip. It opens anchored at the workspace root, and an
    // out-of-workspace choice re-prompts instead of returning a path that
    // would be mis-resolved.
    const saveRoot = activeWorkspaceRoot();
    const isGuestSession =
        sessionManager.isConnected() && sessionManager.getRole() === 'guest';
    if (!saveRoot) {
        await dialog.showMessageBox({
            message: 'Open a workspace folder before saving files.',
            type: 'warning',
        });
        return null;
    }

    const fileName = defaultPath || `untitled${PATCH_EXTENSION}`;
    while (true) {
        const result = await dialog.showSaveDialog({
            defaultPath: path.join(saveRoot, fileName),
            filters: [
                PATCH_FILE_FILTER,
                { extensions: ['*'], name: 'All Files' },
            ],
        });

        if (result.canceled || !result.filePath) {
            return null;
        }

        if (activeWorkspaceRoot() !== saveRoot) {
            return null;
        }

        const contained = resolveWorkspacePath(
            saveRoot,
            result.filePath,
            isGuestSession ? undefined : workspaceLinkedFolders,
        );
        if (contained) {
            const rel = path.relative(saveRoot, contained);
            if (
                isGuestSession &&
                fileTreeHasPath(sessionManager.getSnapshot().fileTree, rel)
            ) {
                const confirm = await dialog.showMessageBox({
                    buttons: ['Replace', 'Cancel'],
                    cancelId: 1,
                    defaultId: 1,
                    detail: `${rel} already exists in the host workspace.`,
                    message: 'Replace existing file on host?',
                    type: 'warning',
                });
                if (confirm.response !== 0) {
                    continue;
                }
            }
            return rel;
        }

        await dialog.showMessageBox({
            detail: `Choose a location inside ${saveRoot}.`,
            message: 'Files can only be saved inside the current workspace.',
            type: 'warning',
        });
    }
});

registerIPCHandler(
    'FS_SHOW_INPUT_DIALOG',
    // @ts-expect-error - async handler returns Promise
    async (title: string, defaultValue?: string) => {
        // Electron doesn't have a built-in input dialog, so we'll use a save dialog for now
        // A proper implementation would create a custom BrowserWindow with a form
        const result = await dialog.showSaveDialog({
            defaultPath: defaultValue || '',
            filters: [
                PATCH_FILE_FILTER,
                { name: 'All Files', extensions: ['*'] },
            ],
            title,
        });

        if (result.canceled || !result.filePath) {
            return null;
        }

        // Return just the filename for rename operations
        return path.basename(result.filePath);
    },
);

registerIPCHandler('SHOW_UNSAVED_CHANGES_DIALOG', async (fileName: string) => {
    const result = await dialog.showMessageBox({
        type: 'warning',
        buttons: ['Save', "Don't Save", 'Cancel'],
        defaultId: 0, // Save is default (primary)
        cancelId: 2, // Cancel
        message: `Do you want to save the changes you made to ${fileName}?`,
        detail: "Your changes will be lost if you don't save them.",
    });

    return result.response; // Returns the button index: 0=Save, 1=Don't Save, 2=Cancel
});

// Config IPC handlers
registerIPCHandler('CONFIG_READ', () => {
    configStore.ensureExists();
    return configStore.load();
});

registerIPCHandler('CONFIG_WRITE', (partial: Partial<AppConfig>) => {
    configStore.ensureExists();
    configStore.update((config) => {
        Object.assign(config, partial);
    });
    if (partial.prettier) {
        lspSupervisor.updateSettings(partial.prettier);
    }
});

// User keybinding overrides. The file is VS Code-style `keybindings.json`,
// which is JSONC (comments + trailing commas), so it is tolerated here.
// `args` is passed through verbatim, so it accepts any JSON value.
const KeybindingOverrideSchema = z.object({
    key: z.string().min(1),
    command: z.string().nullable(),
    when: z.string().optional(),
    args: z.unknown().optional(),
});

const KEYBINDINGS_TEMPLATE = `// Shoreline keybindings — VS Code keybindings.json format.
//
// "key" uses VS Code syntax: cmd / ctrl / alt / shift, and chords separated
// by spaces (e.g. "cmd+k cmd+i"). "command" is a Shoreline command
// (shoreline.*) or a Monaco editor command (editor.action.revealDefinition,
// cursorDown, ...). Prefix a command with "-" to remove a binding. Changes
// take effect when you save this file.
[
    // { "key": "cmd+enter", "command": "shoreline.updatePatch" },
    // { "key": "cmd+.", "command": "shoreline.stop" },
    // { "key": "cmd+p", "command": "shoreline.showCommandPalette" },
    // {
    //     "key": "f12",
    //     "command": "editor.action.revealDefinition",
    //     "when": "editorTextFocus"
    // }
]
`;

function loadUserKeybindings(): KeybindingOverride[] {
    try {
        if (!fs.existsSync(KEYBINDINGS_FILE)) {
            return [];
        }
        const raw = fs.readFileSync(KEYBINDINGS_FILE, 'utf-8').trim();
        if (raw.length === 0) {
            return [];
        }
        // VS Code's keybindings.json is JSONC (comments + trailing commas);
        // jsonc-parser tolerates both and recovers from minor syntax errors.
        const errors: ParseError[] = [];
        const parsed: unknown = parseJsonc(raw, errors, {
            allowTrailingComma: true,
        });
        if (errors.length > 0) {
            console.error('keybindings.json has JSON syntax errors:', errors);
        }
        if (!Array.isArray(parsed)) {
            console.error('keybindings.json must be a JSON array; ignoring.');
            return [];
        }
        // Validate per entry so one malformed binding does not discard the
        // rest of the file (matches VS Code's lenient behaviour).
        const out: KeybindingOverride[] = [];
        for (const entry of parsed) {
            const result = KeybindingOverrideSchema.safeParse(entry);
            if (result.success) {
                out.push(result.data);
            } else {
                console.warn(
                    '[keybindings] dropping invalid entry:',
                    result.error.flatten(),
                );
            }
        }
        return out;
    } catch (error) {
        console.error('Error loading user keybindings:', error);
        return [];
    }
}

/** Create the keybindings file with a commented template if it is missing. */
function ensureKeybindingsFile(): string {
    try {
        if (!fs.existsSync(KEYBINDINGS_FILE)) {
            fs.writeFileSync(KEYBINDINGS_FILE, KEYBINDINGS_TEMPLATE, 'utf-8');
        }
    } catch (error) {
        console.error('Error creating keybindings.json:', error);
    }
    return KEYBINDINGS_FILE;
}

registerIPCHandler('CLIPBOARD_WRITE_TEXT', (text) => clipboard.writeText(text));

registerIPCHandler('KEYBINDINGS_GET_PATH', () => KEYBINDINGS_FILE);
registerIPCHandler('KEYBINDINGS_READ_USER', () => loadUserKeybindings());
registerIPCHandler('KEYBINDINGS_ENSURE_FILE', () => ensureKeybindingsFile());

// Update operations
ipcMain.handle(IPC_CHANNELS.UPDATE_CHECK, async () => {
    await checkForUpdateAvailability();
});

ipcMain.handle(IPC_CHANNELS.UPDATE_DOWNLOAD, () => {
    if (!supportsAutoUpdater) {
        if (latestReleaseUrl) {
            void shell.openExternal(latestReleaseUrl);
        }
        return;
    }
    if (updateRetryTimer) {
        clearTimeout(updateRetryTimer);
        updateRetryTimer = null;
    }
    updateDownloadActive = true;
    updateFeedRetries = 0;
    sendUpdateEvent(IPC_CHANNELS.UPDATE_DOWNLOADING);
    autoUpdater.checkForUpdates();
});

registerIPCHandler('RELEASE_NOTES_WHATS_NEW', () => {
    const currentVersion = app.getVersion();
    const { lastSeenVersion } = configStore.load();
    if (lastSeenVersion === currentVersion) {
        return { currentVersion, releaseNotes: [] };
    }
    const releaseNotes = whatsNewSince(
        bundledChangelog(),
        lastSeenVersion,
        currentVersion,
        isFreshInstall,
    );
    configStore.update((config) => {
        config.lastSeenVersion = currentVersion;
    });
    return { currentVersion, releaseNotes };
});

registerIPCHandler('RELEASE_NOTES_GET_ALL', async () => {
    let published: ReleaseNotes[] = [];
    try {
        const releases = await fetchPublishedReleases(GITHUB_REPO);
        published = releases?.map((release) => release.notes) ?? [];
    } catch (err) {
        console.warn('[release-notes] Fetching releases failed:', err);
    }
    return {
        currentVersion: app.getVersion(),
        fullChangelogUrl: FULL_CHANGELOG_URL,
        releaseNotes: mergeReleaseNotes(published, bundledChangelog()),
    };
});

ipcMain.handle(IPC_CHANNELS.UPDATE_INSTALL, () => {
    if (!supportsAutoUpdater) {
        return;
    }
    autoUpdater.quitAndInstall();
});

/**
 * Create the main application window
 */
const createWindow = (): void => {
    const isMac = process.platform === 'darwin';

    // Create the browser window.
    mainWindow = new BrowserWindow({
        height: 1000,
        show: !BACKGROUND_LAUNCH,
        titleBarStyle: isMac ? 'hiddenInset' : 'default',
        trafficLightPosition: isMac ? { x: 12, y: 10 } : undefined,
        webPreferences: {
            // backgroundThrottling is left at its power-saving default and
            // flipped off only while publishing to Syphon or while the
            // performance window is open (see applySyphonRenderTuning), so a
            // backgrounded window keeps feeding both at full rate without
            // paying the cost when neither is in use.
            preload: path.join(__dirname, 'preload.cjs'),
        },
        title: app.name,
        width: 1500,
    });
    if (BACKGROUND_LAUNCH) showInBackground(mainWindow);

    // The editor window opens the performance window itself, so it can draw
    // into that window's canvas.
    trackPerformanceWindow(mainWindow, () => {
        if (syphonTarget === 'performance' && syphonBridge?.isEnabled) {
            syphonBridge.stop();
            syncSyphonMenuItem();
        }
    });
    if (BACKGROUND_LAUNCH) {
        mainWindow.webContents.on('did-create-window', showInBackground);
    }
    setPerformanceAspect(configStore.load().performanceAspect ?? 'free');
    // The performance window is the app's only child window; any other open
    // (such as a link in an editor hover) goes to the system browser.
    mainWindow.webContents.setWindowOpenHandler(({ frameName, url }) => {
        if (frameName === PERFORMANCE_WINDOW_NAME) {
            return {
                action: 'allow',
                overrideBrowserWindowOptions: {
                    backgroundColor: '#000000',
                    height: 720,
                    show: !BACKGROUND_LAUNCH,
                    title: 'Shoreline Performance',
                    width: 1280,
                },
            };
        }
        if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
        return { action: 'deny' };
    });

    // Keep the app name as the title rather than index.html's static <title>.
    mainWindow.on('page-title-updated', (event) => event.preventDefault());

    // Drop any open trace sessions if the renderer reloads or crashes.
    mainWindow.webContents.on('did-start-navigation', (details) => {
        if (details.isMainFrame && !details.isSameDocument) {
            closeAllTraceSessions();
        }
    });
    mainWindow.webContents.on('render-process-gone', () => {
        closeAllTraceSessions();
    });

    // Quit app when window is closed (on all platforms, including macOS)
    mainWindow.on('close', () => {
        app.quit();
    });

    // And load the index.html of the app.
    const loadRenderer = (): void => {
        if (!mainWindow || mainWindow.isDestroyed()) {
            return;
        }
        if (MAIN_WINDOW_VITE_DEV_SERVER_URL) {
            void mainWindow.loadURL(MAIN_WINDOW_VITE_DEV_SERVER_URL);
        } else {
            void mainWindow.loadFile(
                path.join(
                    __dirname,
                    `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`,
                ),
            );
        }
    };

    // The window can come up before the Vite dev server is serving, which
    // fails the initial load and leaves a white screen with no retry. Reload
    // on failure so the renderer appears on its own once the server is up.
    mainWindow.webContents.on('did-fail-load', (_event, errorCode) => {
        // ERR_ABORTED (-3) is a normal aborted navigation (e.g. HMR), not a
        // real failure — retrying it would loop.
        if (errorCode === -3) {
            return;
        }
        setTimeout(loadRenderer, 500);
    });

    // Flush pending logs and held fallback warnings when the renderer is
    // ready — anything sent earlier would be dropped by the loading page.
    mainWindow.webContents.on('did-finish-load', () => {
        flushPendingLogs();
        sendLanguageStatus(lspSupervisor.status);
        if (pendingDeviceNotice) {
            const { notice, disconnected } = pendingDeviceNotice;
            pendingDeviceNotice = null;
            sendDeviceNotice(notice, disconnected);
        }
        fallbackWarnings.attach((warning) => {
            if (mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.webContents.send(
                    IPC_CHANNELS.AUDIO_FALLBACK_WARNING,
                    warning,
                );
            }
        });
    });

    loadRenderer();

    // Start watching config file for changes
    startConfigWatcher();
};

// Command id -> Electron accelerator, pushed from the renderer's resolved
// keymap so the application menu shows the same shortcuts as the editor
// context menu (and reflects user keybindings.json overrides).
let menuAccelerators: Record<string, string> = {};
let menuAcceleratorsReceived = false;

/**
 * Accelerator for a command. Until the renderer pushes the resolved keymap,
 * fall back to the built-in default so the menu isn't blank at startup.
 * Once pushed, the map is authoritative: a command it omits (a binding the
 * user removed) gets no accelerator, so removals take effect and the
 * application menu stays in sync with the editor context menu.
 */
function menuAccelerator(
    commandId: string,
    fallback: string,
): string | undefined {
    return menuAcceleratorsReceived ? menuAccelerators[commandId] : fallback;
}

/**
 * Accelerator fields for an application-menu item. The renderer keymap
 * (tinykeys) is the single dispatcher for every shortcut, so the menu displays
 * the resolved accelerator but does NOT register it. Registering would make the
 * accelerator fire on Windows/Linux *in addition to* the keydown reaching the
 * renderer, double-dispatching the command (e.g. two buffers per Ctrl+N).
 */
function menuShortcut(
    commandId: string,
    fallback: string,
): Pick<
    Electron.MenuItemConstructorOptions,
    'accelerator' | 'registerAccelerator'
> {
    return {
        accelerator: menuAccelerator(commandId, fallback),
        registerAccelerator: false,
    };
}

/** Asks the editor window to open or close the performance window, which it owns. */
function sendPerformanceWindowToggle(): void {
    if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(MENU_CHANNELS.TOGGLE_PERFORMANCE_WINDOW);
    }
}

/**
 * Create the application menu
 */
const createMenu = (): void => {
    const isMac = process.platform === 'darwin';

    const template: Electron.MenuItemConstructorOptions[] = [
        // App menu (macOS only)
        ...(isMac
            ? ([
                  {
                      label: app.name,
                      submenu: [
                          { role: 'about' },
                          { type: 'separator' },
                          {
                              click: async () => {
                                  await checkForUpdateAvailability();
                              },
                              label: 'Check for Updates...',
                          },
                          { type: 'separator' },
                          {
                              ...menuShortcut(
                                  'shoreline.openSettings',
                                  'Cmd+,',
                              ),
                              click: () => {
                                  if (mainWindow && !mainWindow.isDestroyed()) {
                                      mainWindow.webContents.send(
                                          MENU_CHANNELS.OPEN_SETTINGS,
                                      );
                                  }
                              },
                              label: 'Settings...',
                          },
                          { type: 'separator' },
                          { role: 'services' },
                          { type: 'separator' },
                          { role: 'hide' },
                          { role: 'hideOthers' },
                          { role: 'unhide' },
                          { type: 'separator' },
                          { role: 'quit' },
                      ],
                  },
              ] satisfies Electron.MenuItemConstructorOptions[])
            : []),
        // File menu
        {
            label: 'File',
            submenu: [
                {
                    ...menuShortcut('shoreline.newFile', 'CmdOrCtrl+N'),
                    click: (_item, focusedWindow) => {
                        if (focusedWindow) {
                            BrowserWindow.fromId(
                                focusedWindow.id,
                            )?.webContents.send(MENU_CHANNELS.NEW_FILE);
                        }
                    },
                    label: 'New File',
                },
                {
                    ...menuShortcut('shoreline.openWorkspace', 'CmdOrCtrl+O'),
                    click: (_item, focusedWindow) => {
                        if (focusedWindow) {
                            BrowserWindow.fromId(
                                focusedWindow.id,
                            )?.webContents.send(MENU_CHANNELS.OPEN_WORKSPACE);
                        }
                    },
                    label: 'Open Workspace...',
                },
                { type: 'separator' },
                {
                    ...menuShortcut('shoreline.save', 'CmdOrCtrl+S'),
                    click: (_item, focusedWindow) => {
                        if (focusedWindow) {
                            BrowserWindow.fromId(
                                focusedWindow.id,
                            )?.webContents.send(MENU_CHANNELS.SAVE);
                        }
                    },
                    label: 'Save',
                },
                {
                    ...menuShortcut('shoreline.closeBuffer', 'CmdOrCtrl+W'),
                    click: (_item, focusedWindow) => {
                        if (focusedWindow) {
                            BrowserWindow.fromId(
                                focusedWindow.id,
                            )?.webContents.send(MENU_CHANNELS.CLOSE_BUFFER);
                        }
                    },
                    label: 'Close Buffer',
                },
                { type: 'separator' },
                ...(isMac
                    ? []
                    : ([
                          {
                              ...menuShortcut(
                                  'shoreline.openSettings',
                                  'Ctrl+,',
                              ),
                              click: () => {
                                  if (mainWindow && !mainWindow.isDestroyed()) {
                                      mainWindow.webContents.send(
                                          MENU_CHANNELS.OPEN_SETTINGS,
                                      );
                                  }
                              },
                              label: 'Settings...',
                          },
                      ] satisfies Electron.MenuItemConstructorOptions[])),
                isMac ? { role: 'close' } : { role: 'quit' },
            ],
        },
        // Edit menu
        {
            label: 'Edit',
            submenu: [
                { role: 'undo' },
                { role: 'redo' },
                { type: 'separator' },
                { role: 'cut' },
                { role: 'copy' },
                { role: 'paste' },
                ...(isMac
                    ? ([
                          { role: 'pasteAndMatchStyle' },
                          { role: 'delete' },
                          { role: 'selectAll' },
                      ] satisfies Electron.MenuItemConstructorOptions[])
                    : ([
                          { role: 'delete' },
                          { type: 'separator' },
                          { role: 'selectAll' },
                      ] satisfies Electron.MenuItemConstructorOptions[])),
            ],
        },
        // View menu
        {
            label: 'View',
            submenu: [
                { role: 'reload' },
                { role: 'forceReload' },
                { role: 'toggleDevTools' },
                { type: 'separator' },
                { role: 'resetZoom' },
                { role: 'zoomIn' },
                { role: 'zoomOut' },
                { type: 'separator' },
                { role: 'togglefullscreen' },
                { type: 'separator' },
                {
                    click: () => {
                        if (mainWindow && !mainWindow.isDestroyed()) {
                            mainWindow.webContents.send(
                                MENU_CHANNELS.OPEN_ENGINE_HEALTH,
                            );
                        }
                    },
                    label: 'Engine Health...',
                },
                {
                    click: () => {
                        if (mainWindow && !mainWindow.isDestroyed()) {
                            mainWindow.webContents.send(
                                MENU_CHANNELS.OPEN_MODULE_PROFILE,
                            );
                        }
                    },
                    label: 'Module Profile...',
                },
                {
                    ...menuShortcut(
                        'shoreline.togglePerformanceWindow',
                        isMac ? 'Ctrl+Shift+V' : 'Ctrl+Shift+Y',
                    ),
                    click: () =>
                        togglePerformanceWindow(sendPerformanceWindowToggle),
                    label: 'Toggle Performance Window',
                },
                {
                    label: 'Performance Window Fullscreen',
                    submenu: performanceFullscreenMenu(
                        sendPerformanceWindowToggle,
                    ),
                },
                {
                    click: () => {
                        if (mainWindow && !mainWindow.isDestroyed()) {
                            mainWindow.webContents.send(
                                MENU_CHANNELS.TOGGLE_MIXER,
                            );
                        }
                    },
                    ...menuShortcut(
                        'shoreline.toggleMixer',
                        'CmdOrCtrl+Shift+M',
                    ),
                    label: 'Toggle Mixer',
                },
                // Publish the window as a Syphon source (macOS 14+ only; hidden
                // elsewhere so the helper never crash-loops on an unsupported OS).
                ...(SyphonBridge.supported
                    ? ([
                          { type: 'separator' },
                          {
                              checked: syphonPublishing('editor'),
                              // Funnels through the same toggle as the
                              // shoreline.toggleSyphon command (palette/keymap).
                              click: () => {
                                  toggleSyphonPublish('editor');
                              },
                              id: SYPHON_MENU_ITEM_ID,
                              label: 'Toggle Syphon Output',
                              type: 'checkbox',
                          },
                          {
                              checked: syphonPublishing('performance'),
                              click: () => {
                                  toggleSyphonPublish('performance');
                              },
                              id: SYPHON_PERFORMANCE_MENU_ITEM_ID,
                              label: 'Toggle Syphon Output (Performance Window)',
                              type: 'checkbox',
                          },
                      ] as Electron.MenuItemConstructorOptions[])
                    : []),
            ],
        },
        // Run menu
        {
            label: 'Run',
            submenu: [
                {
                    ...menuShortcut('shoreline.updatePatch', 'Ctrl+Enter'),
                    click: (_item, focusedWindow) => {
                        if (focusedWindow) {
                            BrowserWindow.fromId(
                                focusedWindow.id,
                            )?.webContents.send(MENU_CHANNELS.UPDATE_PATCH);
                        }
                    },
                    label: 'Update Patch',
                },
                {
                    ...menuShortcut(
                        'shoreline.updatePatchNextBeat',
                        'Ctrl+Shift+Enter',
                    ),
                    click: (_item, focusedWindow) => {
                        if (focusedWindow) {
                            BrowserWindow.fromId(
                                focusedWindow.id,
                            )?.webContents.send(
                                MENU_CHANNELS.UPDATE_PATCH_NEXT_BEAT,
                            );
                        }
                    },
                    label: 'Update Patch (Next Beat)',
                },
                {
                    ...menuShortcut('shoreline.stop', 'Ctrl+.'),
                    click: (_item, focusedWindow) => {
                        if (focusedWindow) {
                            BrowserWindow.fromId(
                                focusedWindow.id,
                            )?.webContents.send(MENU_CHANNELS.STOP);
                        }
                    },
                    label: 'Stop Sound',
                },
                {
                    ...menuShortcut('shoreline.cancelQueuedUpdate', 'Ctrl+\\'),
                    click: (_item, focusedWindow) => {
                        if (focusedWindow) {
                            BrowserWindow.fromId(
                                focusedWindow.id,
                            )?.webContents.send(
                                MENU_CHANNELS.CANCEL_QUEUED_UPDATE,
                            );
                        }
                    },
                    label: 'Cancel Queued Update',
                },
                // { type: 'separator' },
                // {
                //     Label: 'Toggle Recording',
                //     Accelerator: 'Ctrl+R',
                //     Click: (_item, focusedWindow) => {
                //         If (focusedWindow) {
                //             BrowserWindow.fromId(
                //                 FocusedWindow.id,
                //             )?.webContents.send(MENU_CHANNELS.TOGGLE_RECORDING);
                //         }
                //     },
                // },
            ],
        },
        // Window menu
        {
            role: 'windowMenu',
        },
        // Check for Updates is already in the App menu on macOS, so only add
        // it to Help elsewhere.
        {
            role: 'help',
            submenu: [
                {
                    click: () => {
                        if (mainWindow && !mainWindow.isDestroyed()) {
                            mainWindow.webContents.send(
                                MENU_CHANNELS.SHOW_RELEASE_NOTES,
                            );
                        }
                    },
                    label: 'Release Notes',
                },
                {
                    click: () => {
                        void shell.openExternal(FULL_CHANGELOG_URL);
                    },
                    label: 'Full Changelog on GitHub',
                },
                ...(!isMac
                    ? ([
                          { type: 'separator' },
                          {
                              click: async () => {
                                  await checkForUpdateAvailability();
                              },
                              label: 'Check for Updates...',
                          },
                      ] satisfies Electron.MenuItemConstructorOptions[])
                    : []),
            ],
        },
    ];

    const menu = Menu.buildFromTemplate(template);
    Menu.setApplicationMenu(menu);
};

// The renderer pushes resolved accelerators once the keymap loads (and on
// every change); rebuild the application menu so its shortcuts stay in sync
// with the editor context menu and the user's keybindings.json.
registerIPCHandler('MENU_SET_ACCELERATORS', (accelerators) => {
    menuAccelerators = accelerators ?? {};
    menuAcceleratorsReceived = true;
    createMenu();
});

// This method will be called when Electron has finished
// Initialization and is ready to create browser windows.
// Some APIs can only be used after this event occurs.
// The scheme that serves workspace media must be declared before the app is ready.
registerMediaScheme();

function sendToMainWindow(channel: string, ...args: unknown[]): void {
    if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(channel, ...args);
    }
}

const sessionManager = new SessionManager({
    cacheRoot: path.join(app.getPath('userData'), 'session-cache'),
    discardPreparedSessionPatch,
    getCodeStyle: () =>
        codeStyleFromPrettier(
            resolvePrettierOptions(configStore.load().prettier),
        ),
    getHostWorkspaceRoot: () => currentWorkspaceRoot,
    getSchemas: () => schemas,
    listWorkspaceTree: async (root) => readWorkspaceTree(root).entries,
    onClockConfig: (config) => {
        try {
            if (config !== null) {
                synth.enableLink(false);
            }
            synth.setSessionClock(config);
        } catch (err) {
            console.warn('Failed to update session clock:', err);
        }
    },
    onControlApply: (event) => {
        sendToMainWindow(IPC_CHANNELS.SESSION_ON_CONTROL_APPLY, event);
    },
    onCursor: (event) => {
        sendToMainWindow(IPC_CHANNELS.SESSION_ON_CURSOR, event);
    },
    onFileSaved: (filePath, content) => {
        sendToMainWindow(IPC_CHANNELS.SESSION_ON_FILE_SAVED, {
            content,
            filePath,
        });
    },
    onPathDeleted: (event) => {
        sendToMainWindow(IPC_CHANNELS.SESSION_ON_PATH_DELETED, event);
    },
    onPathRenamed: (event) => {
        sendToMainWindow(IPC_CHANNELS.SESSION_ON_PATH_RENAMED, event);
    },
    onPlaybackCommand: (command) => {
        sendToMainWindow(IPC_CHANNELS.SESSION_ON_PLAYBACK, command);
    },
    onStateChange: (snapshot) => {
        if (snapshot.status === 'connecting') {
            try {
                synth.enableLink(false);
            } catch {
                // Ignore if audio engine isn't initialized yet.
            }
        }
        sendToMainWindow(IPC_CHANNELS.SESSION_ON_STATE, snapshot);
    },
    onWorkspaceTreeChanged: () => {
        sendToMainWindow(IPC_CHANNELS.FS_TREE_ON_CHANGE);
    },
    onYjsUpdate: (event) => {
        sendToMainWindow(IPC_CHANNELS.SESSION_ON_YJS_UPDATE, event);
    },
    prepareSessionPatch,
    prewarmAsset: async (entry) => {
        const rel = entry.path.replace(/^\/+/, '');
        const rooted = `/${rel}`;
        const root = activeWorkspaceRoot();
        if (root) {
            synth.setWavWorkspace(root);
        }
        try {
            if (entry.kind === 'wav') {
                await synth.preloadWav(rooted);
            } else if (entry.kind === 'drawing') {
                await synth.preloadDrawing(rooted, true);
            } else if (entry.kind === 'video' && root) {
                await synth.preloadMediaAudio(rel);
            }
        } catch {
            // Best-effort pre-warm; actual DSL execution surfaces decode errors.
        }
    },
    readFileForEditor: async (absPath) => readEditorContent(absPath),
    trashPath: async (absPath) => {
        await shell.trashItem(absPath);
    },
    validatePlaybackCandidate: async (
        bufferPath,
        source,
        committedRegistry,
        targetSlotIds,
    ) => {
        const root = activeWorkspaceRoot();
        const uri = root
            ? pathToFileURL(path.join(root, bufferPath)).href
            : undefined;
        const signal = new AbortController().signal;
        const baseOptions = buildExecutionOptions();
        const accessedAssets = new Set<string>();
        const trackAsset = (assetPath: string) => {
            const clean = assetPath.replace(/\\/g, '/').replace(/^\/+/, '');
            if (clean && !clean.startsWith('builtin/')) {
                accessedAssets.add(clean);
            }
        };
        const sub = await executeSl2WithAssetPreload(
            source,
            uri,
            signal,
            () => {
                const cloneReg = new SlotRegistry();
                cloneReg.commit(new Map(committedRegistry.snapshots));
                return executeSl2Subprograms(
                    source,
                    schemas,
                    cloneReg,
                    lspSubprogramTranspiler(uri, signal),
                    {
                        ...baseOptions,
                        autoCommit: false,
                        loadDrawing: (drawingPath, blend) => {
                            trackAsset(drawingPath);
                            return baseOptions.loadDrawing(drawingPath, blend);
                        },
                        loadMediaAudio: (mediaPath) => {
                            trackAsset(mediaPath);
                            return baseOptions.loadMediaAudio(mediaPath);
                        },
                        loadSyx: (syxPath) => {
                            trackAsset(syxPath);
                            return baseOptions.loadSyx(syxPath);
                        },
                        loadWav: (wavPath) => {
                            trackAsset(wavPath);
                            return baseOptions.loadWav(wavPath);
                        },
                        mediaExists: (relative) => {
                            trackAsset(relative);
                            return baseOptions.mediaExists(relative);
                        },
                        targetSlotIds,
                        validatePatch: validatePatchGraph,
                    },
                );
            },
        );
        if (sub.status === 'unavailable') {
            throw new Error(`Could not compile this patch. ${sub.reason}`);
        }
        if (sub.status === 'refused') {
            if (sub.diagnostics.length > 0) {
                throw patchRefusal(source, [...sub.diagnostics]);
            }
            throw new Error(
                sub.slotErrors.map((e) => e.message).join('\n') ||
                    'Patch could not run',
            );
        }
        const runtimeErrors = new Map<string, string>();
        for (const err of sub.slotErrors) {
            if (!runtimeErrors.has(err.slotId)) {
                runtimeErrors.set(err.slotId, err.message);
            }
        }
        return {
            accessedAssets: [...accessedAssets],
            runtimeErrors,
        };
    },
    writeFileFromEditor: async (absPath, content) => {
        const toWrite = isPatchPath(absPath)
            ? stampPatchVersionSource(content, app.getVersion())
            : content;
        // Record before writing (under both raw and realpath spellings) so the
        // file watcher firing synchronously on write recognises our own save.
        lastWrittenContent.set(absPath, content);
        try {
            const real = fs.realpathSync(absPath);
            if (real !== absPath) {
                lastWrittenContent.set(real, content);
            }
        } catch {
            // File may not exist yet; raw spelling covers creation.
        }
        await fs.promises.writeFile(absPath, toWrite, 'utf-8');
    },
});

registerIPCHandler('SESSION_HOST', (options) =>
    sessionManager.hostSession(options),
);
registerIPCHandler('SESSION_JOIN', (options) =>
    sessionManager.joinSession(options),
);
registerIPCHandler('SESSION_LEAVE', () => sessionManager.leaveSession());
registerIPCHandler('SESSION_APPROVE_JOIN', (requestId) => {
    sessionManager.approveJoinRequest(requestId);
});
registerIPCHandler('SESSION_DENY_JOIN', (requestId) => {
    sessionManager.denyJoinRequest(requestId);
});
registerIPCHandler('SESSION_GET_STATE', () => sessionManager.getSnapshot());
registerIPCHandler('SESSION_OPEN_FILE', (relativePath) =>
    sessionManager.openFile(relativePath),
);
registerIPCHandler('SESSION_CLOSE_FILE', (relativePath) => {
    sessionManager.closeFile(relativePath);
});
registerIPCHandler('SESSION_OPEN_SHARED_EDITOR', (relativePath) =>
    sessionManager.openSharedEditor(relativePath),
);
registerIPCHandler('SESSION_CREATE_UNTITLED', (content) =>
    sessionManager.createUntitledBuffer(content),
);
registerIPCHandler('SESSION_CLOSE_SHARED_EDITOR', (relativePath) =>
    sessionManager.closeSharedEditor(relativePath),
);
registerIPCHandler(
    'SESSION_PROMOTE_UNTITLED',
    (untitledPath, filePath, content) =>
        sessionManager.promoteUntitled(untitledPath, filePath, content),
);
registerIPCHandler('SESSION_GET_DOC_STATE', (relativePath) =>
    sessionManager.getDocState(relativePath),
);
registerIPCHandler('SESSION_APPLY_YJS_UPDATE', (relativePath, update) => {
    sessionManager.applyLocalYjsUpdate(
        relativePath,
        update instanceof Uint8Array ? update : new Uint8Array(update),
    );
});
registerIPCHandler('SESSION_UPDATE_CURSOR', (cursor) => {
    sessionManager.updateLocalCursor(cursor);
});
registerIPCHandler('SESSION_UPDATE_NAME', (name) => {
    sessionManager.updateDisplayName(name);
});
registerIPCHandler('SESSION_COMMIT_CONTROL', (intent) =>
    sessionManager.commitControlIntent(intent),
);
registerIPCHandler('SESSION_SEND_LIVE_CONTROL', (event) => {
    sessionManager.sendLiveControl(event);
});
registerIPCHandler(
    'SESSION_SET_CONTROL_LOCK',
    (bufferPath, controlId, locked) => {
        sessionManager.setControlLock(bufferPath, controlId, locked);
    },
);
registerIPCHandler(
    'SESSION_PLAYBACK_RUN',
    (bufferPath, trigger, tempoMeta, scope) =>
        sessionManager.requestPlaybackRun(
            bufferPath,
            trigger,
            tempoMeta,
            scope,
        ),
);
registerIPCHandler('SESSION_PLAYBACK_STOP', () =>
    sessionManager.requestPlaybackStop(),
);
registerIPCHandler('SESSION_CANCEL_ASSET_SYNC', () =>
    sessionManager.cancelAssetSync(),
);
registerIPCHandler('SESSION_CLAIM_SLOT', (bufferPath, slotId, mode, takeover) =>
    sessionManager.claimSlot(bufferPath, slotId, mode, takeover),
);
registerIPCHandler('SESSION_RELEASE_SLOT', (bufferPath, slotId) =>
    sessionManager.releaseSlot(bufferPath, slotId),
);

app.on('ready', () => {
    handleMediaProtocol(
        () => activeWorkspaceRoot(),
        async (relativePath) => {
            if (
                sessionManager.isConnected() &&
                sessionManager.getRole() === 'guest'
            ) {
                await sessionManager.ensureAssetPath(relativePath);
            }
        },
    );

    // In E2E test mode, use the workspace provided via env var
    if (process.env.E2E_WORKSPACE && fs.existsSync(process.env.E2E_WORKSPACE)) {
        currentWorkspaceRoot = process.env.E2E_WORKSPACE;
        console.log('E2E workspace:', currentWorkspaceRoot);
    } else {
        // Load last opened folder
        const config = configStore.load();
        if (config.lastOpenedFolder && fs.existsSync(config.lastOpenedFolder)) {
            currentWorkspaceRoot = config.lastOpenedFolder;
            console.log('Restored last opened folder:', currentWorkspaceRoot);
        }
    }

    watchWorkspace(currentWorkspaceRoot);

    // Audio configuration is already restored during Synthesizer initialization
    // (the config is passed to the constructor)

    createWindow();
    createMenu();
    // The fullscreen entries list the displays, so the menu follows them.
    screen.on('display-added', createMenu);
    screen.on('display-removed', createMenu);
    screen.on('display-metrics-changed', createMenu);
    setupSyphonBridge();

    if (app.isPackaged) {
        initAutoUpdater();
        // Delay first check slightly so the window is visible before a banner appears
        setTimeout(() => void checkForUpdateAvailability(), 5000);
    }

    // Dev-only: register a hotkey to restart the main process.
    // Connecting to the wrapper script's restart socket asks Forge to restart
    // Electron while keeping the Vite dev server alive. The hotkey is
    // system-wide, so a background launch leaves it to the user's instance.
    const devRestartSocket = process.env.DEV_RESTART_SOCKET;
    if (!app.isPackaged && devRestartSocket && !BACKGROUND_LAUNCH) {
        globalShortcut.register('CommandOrControl+Shift+R', () => {
            console.log('[dev] Restarting main process...');
            net.connect(devRestartSocket)
                .on('error', (err) =>
                    console.warn(
                        `[dev] Restart request failed: ${err.message}`,
                    ),
                )
                .end();
        });
    }
});

let sessionQuitFlushed = false;
app.on('before-quit', (event) => {
    if (!sessionQuitFlushed && sessionManager.isActive()) {
        sessionQuitFlushed = true;
        event.preventDefault();
        void Promise.race([
            sessionManager.leaveSession(),
            new Promise<void>((resolve) => setTimeout(resolve, 150)),
        ]).finally(() => {
            app.quit();
        });
    }
});

app.on('will-quit', () => {
    sessionManager.cleanupSyncOnQuit();
    lspSupervisor.shutdown();
    globalShortcut.unregisterAll();
    openFileWatcher.close();
    closeAllTraceSessions();
    syphonBridge?.dispose();
});

// Quit when all windows are closed (on all platforms, including macOS)
app.on('window-all-closed', () => {
    app.quit();
});

// Remove the macOS-specific reactivation behavior since we want single window only
app.on('activate', () => {
    // Prevent window recreation on macOS
    if (BrowserWindow.getAllWindows().length === 0) {
        createWindow();
    }
});

// In this file you can include the rest of your app's specific main process
// Code. You can also put them in separate files and import them here.
