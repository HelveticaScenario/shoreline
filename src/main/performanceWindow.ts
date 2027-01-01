import {
    screen,
    type BrowserWindow,
    type MenuItemConstructorOptions,
} from 'electron';
import { PERFORMANCE_WINDOW_NAME } from '../shared/video/performanceWindowName';

export type PerformanceAspect = 'free' | '16:9' | '4:3' | '1:1' | '9:16';

/** Width over height of each fixed aspect; `free` has none. */
const RATIOS: Record<PerformanceAspect, number> = {
    '1:1': 1,
    '16:9': 16 / 9,
    '4:3': 4 / 3,
    '9:16': 9 / 16,
    free: 0,
};

/** The width and height that give `size` the ratio of `aspect`, keeping its width. */
export function sizeForAspect(
    size: { height: number; width: number },
    aspect: PerformanceAspect,
): { height: number; width: number } {
    const ratio = RATIOS[aspect];
    return ratio === 0
        ? size
        : { height: Math.round(size.width / ratio), width: size.width };
}

let window: BrowserWindow | null = null;
/** The editor window, which opens the performance window. */
let editorWindow: BrowserWindow | null = null;
let aspect: PerformanceAspect = 'free';
/** Where to put the window in fullscreen once the editor has opened it. */
let pendingFullscreenDisplay: number | null = null;
/**
 * How long an asked-for open may take before it counts as failed. The editor
 * may refuse to open the window, or never hear the request.
 */
const OPEN_TIMEOUT_MS = 2000;
/** Runs out an asked-for open that has not produced a window yet. */
let openTimeout: ReturnType<typeof setTimeout> | null = null;
/** The window's bounds before it went fullscreen, to return to. */
let restoreBounds: Electron.Rectangle | null = null;

/** The performance window, if it is open. */
export function getPerformanceWindow(): BrowserWindow | null {
    return window !== null && !window.isDestroyed() ? window : null;
}

const isFullscreen = (win: BrowserWindow): boolean =>
    process.platform === 'darwin'
        ? win.isSimpleFullScreen()
        : win.isFullScreen();

function applyAspect(win: BrowserWindow): void {
    if (isFullscreen(win)) return;
    const ratio = RATIOS[aspect];
    win.setAspectRatio(ratio);
    if (ratio !== 0) {
        const [width, height] = win.getContentSize();
        const fitted = sizeForAspect({ height, width }, aspect);
        win.setContentSize(fitted.width, fitted.height);
    }
}

/** Sets the shape of the performance window, now and for windows opened later. */
export function setPerformanceAspect(next: PerformanceAspect): void {
    aspect = next;
    const win = getPerformanceWindow();
    if (win !== null) applyAspect(win);
}

function enterFullscreen(win: BrowserWindow, displayId: number): void {
    const display =
        screen.getAllDisplays().find((d) => d.id === displayId) ??
        screen.getPrimaryDisplay();
    if (!isFullscreen(win)) restoreBounds = win.getBounds();
    win.setAspectRatio(0);
    win.setBounds(display.bounds);
    if (process.platform === 'darwin') win.setSimpleFullScreen(true);
    else win.setFullScreen(true);
}

/** Leaves fullscreen and returns the window to where it was. */
export function exitPerformanceFullscreen(): void {
    pendingFullscreenDisplay = null;
    const win = getPerformanceWindow();
    if (win === null || !isFullscreen(win)) return;
    if (process.platform === 'darwin') win.setSimpleFullScreen(false);
    else win.setFullScreen(false);
    if (restoreBounds !== null) win.setBounds(restoreBounds);
    restoreBounds = null;
    applyAspect(win);
}

function settleOpen(): void {
    if (openTimeout !== null) clearTimeout(openTimeout);
    openTimeout = null;
    pendingFullscreenDisplay = null;
}

/**
 * Asks the editor to open the window through `toggle`, unless an open is
 * already under way, so a second request in that time cannot close it again.
 */
function requestOpen(toggle: () => void): void {
    if (openTimeout !== null) return;
    openTimeout = setTimeout(settleOpen, OPEN_TIMEOUT_MS);
    toggle();
}

/** Opens or closes the performance window through `toggle`, which asks the editor. */
export function togglePerformanceWindow(toggle: () => void): void {
    if (getPerformanceWindow() === null) requestOpen(toggle);
    else toggle();
}

/**
 * Puts the performance window fullscreen on display `displayId`. When the
 * window is not open, `toggle` asks the editor to open it and the window goes
 * fullscreen as soon as it exists.
 */
export function fullscreenPerformanceWindow(
    displayId: number,
    toggle: () => void,
): void {
    const win = getPerformanceWindow();
    if (win === null) {
        pendingFullscreenDisplay = displayId;
        requestOpen(toggle);
        return;
    }
    enterFullscreen(win, displayId);
}

/**
 * Puts the performance window fullscreen on the display it is on, or leaves
 * fullscreen. A window that is not open opens fullscreen, on a display the
 * editor is not on when there is one, so it does not cover the code.
 */
export function togglePerformanceFullscreen(toggle: () => void): void {
    const win = getPerformanceWindow();
    if (win === null) {
        fullscreenPerformanceWindow(audienceDisplay().id, toggle);
    } else if (isFullscreen(win)) {
        exitPerformanceFullscreen();
    } else if (win.isFullScreen()) {
        // On macOS the window's own green button fills a Space, which is
        // apart from simple fullscreen and restores the bounds itself.
        win.setFullScreen(false);
    } else {
        enterFullscreen(win, screen.getDisplayMatching(win.getBounds()).id);
    }
}

/** A display the editor is not on, or the editor's when it is the only one. */
function audienceDisplay(): Electron.Display {
    const editorDisplay =
        editorWindow !== null && !editorWindow.isDestroyed()
            ? screen.getDisplayMatching(editorWindow.getBounds())
            : screen.getPrimaryDisplay();
    return (
        screen.getAllDisplays().find((d) => d.id !== editorDisplay.id) ??
        editorDisplay
    );
}

/**
 * Follows the performance window the editor opens with `window.open`, which
 * main sees as a created window of the editor.
 */
export function trackPerformanceWindow(
    editor: BrowserWindow,
    onClosed: () => void,
): void {
    editorWindow = editor;
    editor.webContents.on('did-create-window', (created, details) => {
        if (details.frameName !== PERFORMANCE_WINDOW_NAME) return;
        window = created;
        created.on('closed', () => {
            window = null;
            restoreBounds = null;
            onClosed();
        });
        const displayId = pendingFullscreenDisplay;
        settleOpen();
        if (displayId !== null) enterFullscreen(created, displayId);
        else applyAspect(created);
    });
}

/**
 * View-menu entries that toggle the performance window's fullscreen, with
 * `shortcut` beside them, and that put it fullscreen on each display.
 */
export function performanceFullscreenMenu(
    toggle: () => void,
    shortcut: MenuItemConstructorOptions,
): MenuItemConstructorOptions[] {
    const displays = screen.getAllDisplays();
    return [
        {
            ...shortcut,
            click: () => togglePerformanceFullscreen(toggle),
            label: 'Toggle Fullscreen',
        },
        { type: 'separator' as const },
        ...displays.map((display, index) => ({
            click: () => fullscreenPerformanceWindow(display.id, toggle),
            label: `Fullscreen on ${index + 1}: ${display.label || 'Display'} (${display.size.width}×${display.size.height})`,
        })),
        { type: 'separator' as const },
        { click: exitPerformanceFullscreen, label: 'Exit Fullscreen' },
    ];
}
