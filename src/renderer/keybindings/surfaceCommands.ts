/**
 * Commands that a part of the app outside the editor runs for itself while
 * the focus is in it, such as undo in the Control Panel or removing the
 * selected point of a Live UI panel, or while it is open, such as closing a
 * dialog. The keymap reaches them through `dispatchCommand`, so
 * `keybindings.json` rebinds them like any other.
 */
import { useEffect, useEffectEvent, type RefObject } from 'react';

/** Runs a command; false leaves its key to whatever else hears it. */
export type SurfaceCommand = (args: unknown) => boolean;

export type SurfaceCommands = Readonly<Record<string, SurfaceCommand>>;

/** Commands only parts of the app outside the editor run; the editor never
 *  hears them. */
export const SURFACE_COMMANDS = [
    { id: 'shoreline.closePanel', label: 'Close the Open Panel or Dialog' },
    { id: 'shoreline.divider.moveLeft', label: 'Divider: Move Left' },
    { id: 'shoreline.divider.moveRight', label: 'Divider: Move Right' },
    { id: 'shoreline.divider.moveUp', label: 'Divider: Move Up' },
    { id: 'shoreline.divider.moveDown', label: 'Divider: Move Down' },
    {
        id: 'shoreline.divider.smallest',
        label: 'Divider: Make Its Panel the Smallest',
    },
    {
        id: 'shoreline.divider.largest',
        label: 'Divider: Make Its Panel the Largest',
    },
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

export type SurfaceCommandId = (typeof SURFACE_COMMANDS)[number]['id'];

const SURFACE_IDS: ReadonlySet<string> = new Set(
    SURFACE_COMMANDS.map(({ id }) => id),
);

/** Whether `id` is a command no part of the app but its own surfaces runs. */
export const isSurfaceCommand = (id: string): boolean => SURFACE_IDS.has(id);

/** The commands of each open panel, the last opened last. */
const panels: SurfaceCommands[] = [];

/** Runs `commands` wherever the focus is, until the returned call. A panel
 *  opened later runs a command first. */
export function bindPanelCommands(commands: SurfaceCommands): () => void {
    panels.push(commands);
    return () => {
        const at = panels.lastIndexOf(commands);
        if (at >= 0) {
            panels.splice(at, 1);
        }
    };
}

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
 * Runs `id` for the innermost surface holding the focus that has it, or else
 * for the last opened panel that has it. False when none does; a surface
 * holding a text field that has the focus runs nothing.
 */
export function runSurfaceCommand(id: string, args: unknown): boolean {
    const focused = document.activeElement;
    if (focused && !isTextEntry(focused)) {
        for (let at: Element | null = focused; at; at = at.parentElement) {
            const command = surfaces.get(at)?.[id];
            if (command) {
                return command(args);
            }
        }
    }
    const command = panels.findLast((panel) => panel[id])?.[id];
    return command ? command(args) : false;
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

/** Runs `close` on `shoreline.closePanel` while `isOpen`. */
export function useClosePanel(isOpen: boolean, close: () => void): void {
    const onClose = useEffectEvent(close);
    useEffect(
        () =>
            isOpen
                ? bindPanelCommands({
                      'shoreline.closePanel': () => {
                          onClose();
                          return true;
                      },
                  })
                : undefined,
        [isOpen],
    );
}
