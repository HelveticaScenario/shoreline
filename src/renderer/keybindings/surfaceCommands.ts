/**
 * Commands that a part of the app outside the editor runs for itself while
 * the focus is in it, such as undo in the Control Panel or removing the
 * selected point of a Live UI panel. The keymap reaches them through
 * `dispatchCommand`, so `keybindings.json` rebinds them like any other.
 */
import { useEffect, type RefObject } from 'react';

/** Runs a command; false leaves its key to whatever else hears it. */
export type SurfaceCommand = (args: unknown) => boolean;

export type SurfaceCommands = Readonly<Record<string, SurfaceCommand>>;

/** Commands only the Live UI panels run; the editor never hears them. */
export const LIVE_UI_COMMANDS = [
    {
        id: 'shoreline.liveUi.deleteSelected',
        label: 'Live UI: Remove the Selected Point',
    },
    { id: 'shoreline.liveUi.deselect', label: 'Live UI: Deselect' },
    {
        id: 'shoreline.liveUi.toggleShortcuts',
        label: 'Live UI: Show or Hide the Shortcuts',
    },
] as const;

export type LiveUiCommand = (typeof LIVE_UI_COMMANDS)[number]['id'];

const LIVE_UI_IDS: ReadonlySet<string> = new Set(
    LIVE_UI_COMMANDS.map(({ id }) => id),
);

/** Whether `id` is a command no surface but a Live UI panel runs. */
export const isLiveUiCommand = (id: string): boolean => LIVE_UI_IDS.has(id);

const surfaces = new Map<Element, SurfaceCommands>();

/** Runs `commands` while the focus is in `element`, until the returned call. */
export function bindSurfaceCommands(
    element: Element,
    commands: SurfaceCommands,
): () => void {
    surfaces.set(element, commands);
    return () => {
        if (surfaces.get(element) === commands) {
            surfaces.delete(element);
        }
    };
}

/** Inputs that take no typing. */
const UNTYPED_INPUTS: ReadonlySet<string> = new Set([
    'button',
    'checkbox',
    'radio',
    'range',
    'reset',
    'submit',
]);

/** Typing in a field keeps its own keys, undo included. */
function isTextEntry(element: Element): boolean {
    if (element instanceof HTMLTextAreaElement) {
        return true;
    }
    if (element instanceof HTMLInputElement) {
        return !UNTYPED_INPUTS.has(element.type);
    }
    return element instanceof HTMLElement && element.isContentEditable;
}

/**
 * Runs `id` for the innermost surface holding the focus that has it. False
 * when none does, or when the focus is in a text field.
 */
export function runSurfaceCommand(id: string, args: unknown): boolean {
    const focused = document.activeElement;
    if (!focused || isTextEntry(focused)) {
        return false;
    }
    for (let at: Element | null = focused; at; at = at.parentElement) {
        const command = surfaces.get(at)?.[id];
        if (command) {
            return command(args);
        }
    }
    return false;
}

/** Runs `commands` while the focus is in the element `ref` holds. */
export function useSurfaceCommands(
    ref: RefObject<Element | null>,
    commands: SurfaceCommands,
): void {
    useEffect(() => {
        const element = ref.current;
        return element ? bindSurfaceCommands(element, commands) : undefined;
    });
}
