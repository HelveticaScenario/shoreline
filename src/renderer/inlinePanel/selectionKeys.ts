import type React from 'react';

/** Delete removes a panel's selected point, and Escape deselects it. */
export function handleSelectionKeys(
    e: React.KeyboardEvent,
    selected: number | null,
    on: {
        onRemove: (index: number) => void;
        onSelect: (index: number | null) => void;
    },
): void {
    if (selected === null) {
        return;
    }
    if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        e.stopPropagation();
        on.onRemove(selected);
    } else if (e.key === 'Escape') {
        e.stopPropagation();
        on.onSelect(null);
    }
}
