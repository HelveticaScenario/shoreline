import type { SurfaceCommandId } from '../keybindings/surfaceCommands';

/**
 * What the keyframe editor's gestures and keys do, as its help lists them. A
 * row with a command shows that command's current shortcut.
 */
export const KEYFRAMES_SHORTCUTS: ({ action: string } & (
    { keys: string } | { command: SurfaceCommandId }
))[] = [
    { action: 'Move a keyframe', keys: 'Drag' },
    { action: 'Move along one axis', keys: 'Alt-drag' },
    { action: 'Move off the grid', keys: 'Shift-drag' },
    { action: 'Add a keyframe', keys: 'Double-click empty space' },
    { action: 'Remove a keyframe', keys: 'Double-click it' },
    {
        action: 'Remove the selected keyframe',
        command: 'shoreline.liveUi.deleteSelected',
    },
    { action: 'Pick a segment', keys: 'Click the curve' },
    { action: 'Shape a curve', keys: 'Drag a handle' },
    {
        action: 'Mirror the handle across its keyframe',
        keys: 'Ctrl-drag a handle',
    },
    {
        action: "Keep the curve smooth, leaving the other handle's length",
        keys: 'Ctrl+Shift-drag a handle',
    },
    { action: 'Paint steps or ramps', keys: 'Drag in pen mode' },
    {
        action: 'Deselect, or close this help',
        command: 'shoreline.liveUi.deselect',
    },
    {
        action: 'Show or hide this help',
        command: 'shoreline.liveUi.toggleShortcuts',
    },
];
