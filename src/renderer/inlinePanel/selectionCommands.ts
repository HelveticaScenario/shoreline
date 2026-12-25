import type { SurfaceCommands } from '../keybindings/surfaceCommands';

/**
 * The commands that remove a panel's selected point and deselect it. With
 * nothing selected they leave their keys alone.
 */
export function selectionCommands(
    selected: number | null,
    on: {
        onRemove: (index: number) => void;
        onSelect: (index: number | null) => void;
    },
): SurfaceCommands {
    return {
        'shoreline.liveUi.deleteSelected': () => {
            if (selected === null) {
                return false;
            }
            on.onRemove(selected);
            return true;
        },
        'shoreline.liveUi.deselect': () => {
            if (selected === null) {
                return false;
            }
            on.onSelect(null);
            return true;
        },
    };
}
