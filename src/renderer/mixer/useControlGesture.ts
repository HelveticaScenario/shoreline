import { useEffect, useEffectEvent, useRef } from 'react';
import { isJumpGesture } from '../components/controlPanel/controlChrome';
import { focusInEditor } from '../keybindings/surfaceCommands';
import type { MixerController } from './MixerController';

/** The values a control takes. */
export interface ControlScale {
    min: number;
    max: number;
    /** What every value is rounded to, and what an arrow key adds. */
    step: number;
    /** What Page Up and Page Down add. */
    page: number;
}

/** Where a pointer gesture started. */
export interface PointerPress {
    clientY: number;
    /** The control's value at the press. */
    value: number;
}

/** A mixer control and what its gestures do. */
export interface ControlGestureTarget {
    mixer: MixerController;
    trackKey: string;
    /** The control's name in its session lock. */
    control: string;
    /** The control's name for a screen reader. */
    label: string;
    scale: ControlScale;
    /** The value the control shows. */
    value: number;
    /** `value` with its unit, for a screen reader. */
    valueText?: string;
    /** The code's value while it differs from `value`. */
    ghost?: number;
    /** A signal or the code alone sets the control, so it takes no input. */
    locked: boolean;
    /** Another peer holds the control, which cancels a gesture in progress. */
    peerLocked: boolean;
    /** The press itself sets the value, where it otherwise only takes hold. */
    setsOnPress?: boolean;
    /** The value the pointer points at, before rounding. */
    pointerValue: (event: React.PointerEvent, press: PointerPress) => number;
    change: (value: number, codeOnly: boolean) => void;
    commit: (value: number, codeOnly: boolean) => void;
    /** Right-click. */
    reset: () => void;
    /** The same with Ctrl/Cmd: put the value that plays back in the code. */
    revert: () => void;
}

/** A gesture in progress. */
interface Gesture {
    codeOnly: boolean;
    value: number;
    /** Whether the gesture has set a value, and so has one to commit. */
    moved: boolean;
    by:
        | { kind: 'pointer'; press: PointerPress }
        /** The key whose release ends the gesture: the last one pressed. */
        | { kind: 'key'; key: string };
}

function snap(value: number, { min, max, step }: ControlScale): number {
    const clamped = Math.min(max, Math.max(min, value));
    return Number((Math.round(clamped / step) * step).toFixed(6));
}

/** The value `key` moves `value` to, or null for a key the control leaves. */
function keyValue(
    key: string,
    value: number,
    scale: ControlScale,
): number | null {
    const { min, max, step, page } = scale;
    // A value in the code can lie past the end of the scale, where a step
    // outward leaves it.
    const up = (by: number) =>
        value >= max ? value : snap(Math.max(min, value) + by, scale);
    const down = (by: number) =>
        value <= min ? value : snap(Math.min(max, value) - by, scale);
    switch (key) {
        case 'ArrowUp':
        case 'ArrowRight':
            return up(step);
        case 'ArrowDown':
        case 'ArrowLeft':
            return down(step);
        case 'PageUp':
            return up(page);
        case 'PageDown':
            return down(page);
        case 'Home':
            return min;
        case 'End':
            return max;
        default:
            return null;
    }
}

/**
 * The gestures of a mixer fader or knob, as the props of the element that
 * shows it. A drag, or a key held down, changes the value as it moves and
 * commits once, when it ends. Ctrl/Cmd held as a drag starts makes the whole
 * drag code-only. A press leaves the focus in the code editor, which keeps the
 * cursor, and takes it from anywhere else, so that undo reaches the code.
 */
export function useControlGesture({
    mixer,
    trackKey,
    control,
    label,
    scale,
    value,
    valueText,
    ghost,
    locked,
    peerLocked,
    setsOnPress = false,
    pointerValue,
    change,
    commit,
    reset,
    revert,
}: ControlGestureTarget) {
    const gestureRef = useRef<Gesture | null>(null);
    const enabled = !locked && !peerLocked;

    const start = (by: Gesture['by'], codeOnly: boolean, from: number) => {
        if (!codeOnly) {
            mixer.edits.setControlLock(trackKey, control, true);
        }
        const gesture = { by, codeOnly, moved: false, value: from };
        gestureRef.current = gesture;
        return gesture;
    };

    const set = (gesture: Gesture, next: number) => {
        gestureRef.current = { ...gesture, moved: true, value: next };
        change(next, gesture.codeOnly);
    };

    const end = () => {
        const gesture = gestureRef.current;
        gestureRef.current = null;
        if (!gesture) {
            return;
        }
        if (peerLocked) {
            mixer.edits.cancelDrag(trackKey, control);
            return;
        }
        if (gesture.moved) {
            commit(gesture.value, gesture.codeOnly);
        }
        if (!gesture.codeOnly) {
            mixer.edits.setControlLock(trackKey, control, false);
        }
    };

    const endBy = (kind: Gesture['by']['kind']) => {
        if (gestureRef.current?.by.kind === kind) {
            end();
        }
    };

    const onPeerLock = useEffectEvent(end);
    useEffect(() => {
        if (peerLocked) {
            onPeerLock();
        }
    }, [peerLocked]);
    // Removing the element ends no gesture by itself, and would leave its
    // session lock held.
    const onUnmount = useEffectEvent(end);
    useEffect(() => () => onUnmount(), []);

    const onPointerDown = (e: React.PointerEvent<HTMLElement>) => {
        // Any press would focus the control, a right press or one a peer's
        // lock refuses included.
        e.preventDefault();
        if (!enabled) {
            return;
        }
        if (focusInEditor() === null) {
            e.currentTarget.focus({ preventScroll: true });
        }
        // Right presses belong to the contextmenu (reset/revert) gesture.
        if (e.button !== 0) {
            return;
        }
        end();
        e.currentTarget.setPointerCapture(e.pointerId);
        const codeOnly = isJumpGesture(e);
        // A code-only drag continues from the code-side value.
        const from = codeOnly ? (ghost ?? value) : value;
        const press = { clientY: e.clientY, value: from };
        const gesture = start({ kind: 'pointer', press }, codeOnly, from);
        if (setsOnPress) {
            set(gesture, snap(pointerValue(e, press), scale));
        }
    };

    const onPointerMove = (e: React.PointerEvent) => {
        const gesture = gestureRef.current;
        if (!enabled || gesture?.by.kind !== 'pointer') {
            return;
        }
        const next = snap(pointerValue(e, gesture.by.press), scale);
        if (next !== gesture.value) {
            set(gesture, next);
        }
    };

    const onKeyDown = (e: React.KeyboardEvent) => {
        const current = gestureRef.current;
        if (current?.by.kind === 'pointer') {
            return;
        }
        const next =
            e.ctrlKey || e.metaKey || e.altKey
                ? null
                : keyValue(e.key, current?.value ?? value, scale);
        // Any other key ends the gesture: the one that starts a shortcut like
        // undo, after which macOS reports no release of the keys held.
        if (next === null) {
            end();
            return;
        }
        if (!enabled) {
            return;
        }
        e.preventDefault();
        // The repeats of a key whose gesture has ended start no other.
        if (!current && e.repeat) {
            return;
        }
        const by = { key: e.key, kind: 'key' } as const;
        const gesture = { ...(current ?? start(by, false, value)), by };
        gestureRef.current = gesture;
        if (next !== gesture.value) {
            set(gesture, next);
        }
    };

    const onKeyUp = (e: React.KeyboardEvent) => {
        const by = gestureRef.current?.by;
        if (by?.kind === 'key' && by.key === e.key) {
            end();
        }
    };

    const resetOrRevert = (e: React.MouseEvent) => {
        if (!enabled) {
            return;
        }
        e.preventDefault();
        // On macOS the press of a Ctrl-drag also arrives here, with the left
        // button.
        const isCtrlPress = e.button === 0 && e.ctrlKey;
        if (isCtrlPress || gestureRef.current?.by.kind === 'pointer') {
            return;
        }
        // The release of a held key would commit its value over the reset.
        endBy('key');
        if (isJumpGesture(e)) {
            revert();
        } else {
            reset();
        }
    };

    const endPointer = () => endBy('pointer');
    return {
        'aria-disabled': !enabled,
        'aria-label': label,
        'aria-valuemax': scale.max,
        'aria-valuemin': scale.min,
        ...(locked
            ? { 'aria-valuetext': 'set in code' }
            : {
                  'aria-valuenow': Math.min(
                      scale.max,
                      Math.max(scale.min, value),
                  ),
                  'aria-valuetext': valueText,
                  tabIndex: 0,
              }),
        onBlur: () => endBy('key'),
        onContextMenu: resetOrRevert,
        onKeyDown,
        onKeyUp,
        // A drag that loses its capture ends here, or moves with no button
        // down would keep setting the value.
        onLostPointerCapture: endPointer,
        onPointerCancel: endPointer,
        onPointerDown,
        onPointerMove,
        onPointerUp: endPointer,
        role: 'slider',
    } as const;
}
