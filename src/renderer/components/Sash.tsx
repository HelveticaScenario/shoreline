import { Separator } from 'react-resizable-panels';
import './Sash.css';

/**
 * A group's `resizeTargetMinimumSize`: as wide as the sash's strip, so a drag
 * never starts on the editor's scrollbar beside it.
 */
export const SASH_TARGET_SIZE = { coarse: 5, fine: 5 };

interface SashProps {
    label: string;
    /** The neighbour the sash sizes, which its grab strip reaches into. */
    into: 'previous' | 'next';
    className?: string;
    /** Restores the panel's default size, on a double-click. */
    onReset: () => void;
}

// The library focuses a pressed separator and moves a focused one with the
// arrow keys. Without a tabindex the element can't take focus, so sashes move
// with the mouse alone and a drag leaves the focus in the editor.
function preventFocus(element: HTMLDivElement | null) {
    element?.removeAttribute('tabindex');
}

/** The drag handle between two panels of a group. */
export function Sash({ label, into, className = '', onReset }: SashProps) {
    return (
        <Separator
            elementRef={preventFocus}
            className={`app-sash into-${into} ${className}`}
            aria-label={label}
            disableDoubleClick
            onDoubleClick={onReset}
        />
    );
}
