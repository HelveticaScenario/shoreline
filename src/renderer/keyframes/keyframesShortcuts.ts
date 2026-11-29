/** What the keyframe editor's gestures and keys do, as its help lists them. */
export const KEYFRAMES_SHORTCUTS: { keys: string; action: string }[] = [
    { action: 'Move a keyframe', keys: 'Drag' },
    { action: 'Move along one axis', keys: 'Alt-drag' },
    { action: 'Move off the grid', keys: 'Shift-drag' },
    { action: 'Add a keyframe', keys: 'Double-click empty space' },
    { action: 'Remove a keyframe', keys: 'Double-click it, or Delete' },
    { action: 'Pick a segment', keys: 'Click the curve' },
    { action: 'Shape a curve', keys: 'Drag a handle' },
    {
        action: 'Mirror the handle across its keyframe',
        keys: 'Ctrl-drag a handle',
    },
    {
        action: "Smooth, keeping that handle's length",
        keys: 'Ctrl+Shift-drag a handle',
    },
    { action: 'Pen mode on or off', keys: 'B' },
    { action: 'Paint steps or ramps', keys: 'Drag in pen mode' },
    { action: 'Deselect, or close this help', keys: 'Esc' },
];
