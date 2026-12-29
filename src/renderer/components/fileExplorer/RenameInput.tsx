import {
    useEffectEvent,
    useLayoutEffect,
    useRef,
    type KeyboardEvent,
    type MouseEventHandler,
    type RefObject,
} from 'react';

/** Focuses the input with the name selected up to its extension. */
function focusStem(input: HTMLInputElement) {
    input.focus();
    const lastDotIndex = input.value.lastIndexOf('.');
    if (lastDotIndex !== -1) {
        input.setSelectionRange(0, lastDotIndex);
    } else {
        input.select();
    }
}

/** The name typed so far for the entry at an absolute path. */
export interface RenameDraft {
    path: string;
    name: string;
}

interface RenameInputProps {
    /** Absolute path of the entry being renamed. */
    path: string;
    name: string;
    /** Keeps what is typed for the entry at `path` while the field is unmounted
     *  with the rename still running, as when its row is scrolled out of a
     *  virtualized list. */
    draftRef?: RefObject<RenameDraft | null>;
    onCommit: (newName: string) => void;
    onCancel: () => void;
    onClick?: MouseEventHandler<HTMLInputElement>;
}

/**
 * The inline name field of a row being renamed. Mount it only while the
 * rename runs: Enter commits, Escape or losing focus cancels. After either
 * key the focus returns to the row, where it is a tree's.
 */
export function RenameInput({
    path,
    name,
    draftRef,
    onCommit,
    onCancel,
    onClick,
}: RenameInputProps) {
    const inputRef = useRef<HTMLInputElement>(null);
    const handleMount = useEffectEvent(() => {
        const input = inputRef.current;
        if (!input) return;
        const typed = draftRef?.current;
        if (typed?.path !== path) {
            if (draftRef) draftRef.current = { name, path };
            focusStem(input);
            return;
        }
        input.value = typed.name;
        // Whatever took the focus meanwhile keeps it.
        if (document.activeElement === document.body) {
            input.focus({ preventScroll: true });
        }
    });
    useLayoutEffect(() => handleMount(), []);

    const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
        if (e.key !== 'Enter' && e.key !== 'Escape') return;
        e.stopPropagation();
        const row = e.currentTarget.closest<HTMLElement>('[role="treeitem"]');
        if (e.key === 'Enter') {
            onCommit(e.currentTarget.value);
        } else {
            onCancel();
        }
        row?.focus({ preventScroll: true });
    };

    return (
        <input
            ref={inputRef}
            type="text"
            className="rename-input"
            defaultValue={name}
            onChange={(e) => {
                if (draftRef) {
                    draftRef.current = {
                        name: e.currentTarget.value,
                        path,
                    };
                }
            }}
            onKeyDown={handleKeyDown}
            onBlur={onCancel}
            onClick={onClick}
        />
    );
}
