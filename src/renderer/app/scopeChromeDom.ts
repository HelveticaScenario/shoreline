import type {
    ScopeTimebase,
    ScopeTriggerSource,
} from '../../shared/dsl/scopeConstants';

/** Control callbacks shared by `ScopeChrome` and `ScopeGroupBar` for one view. */
export interface ScopeControlHandlers {
    onToggleTriggerMode: () => void;
    onToggleSingleMode: () => void;
    onRearmSingle: () => void;
    onDragTriggerThreshold: (volts: number) => void;
    onCommitTriggerThreshold: (volts: number) => void;
    onCancelTriggerThreshold: () => void;
    onAutoScale: () => void;
    onSelectTimebase: (timebase: ScopeTimebase) => void;
    onSelectRange: (range: [number, number]) => void;
    onSelectTriggerSource: (
        laneKey: string | null,
        spec: ScopeTriggerSource | null,
    ) => void;
}

export const suppressBtn = (e: Event) => {
    e.stopPropagation();
    e.preventDefault();
};

export const stopOnly = (e: Event) => {
    e.stopPropagation();
};

export function setText(el: HTMLElement, text: string): void {
    if (el.textContent !== text) {
        el.textContent = text;
    }
}

export function setData(el: HTMLElement, key: string, value: string): void {
    if (el.dataset[key] !== value) {
        el.dataset[key] = value;
    }
}

export function setVisible(el: HTMLElement, visible: boolean): void {
    const display = visible ? '' : 'none';
    if (el.style.display !== display) {
        el.style.display = display;
    }
}

export function makeButton(opts: {
    className: string;
    text?: string;
    title?: string;
    hidden?: boolean;
    onClick: () => void;
}): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = opts.className;
    if (opts.text !== undefined) {
        btn.textContent = opts.text;
    }
    if (opts.title !== undefined) {
        btn.title = opts.title;
    }
    if (opts.hidden) {
        btn.style.display = 'none';
    }
    btn.addEventListener?.('mousedown', suppressBtn);
    btn.addEventListener?.('click', (e) => {
        e.stopPropagation();
        opts.onClick();
    });
    return btn;
}

export function makeSelect(opts: {
    className: string;
    title: string;
    options: ReadonlyArray<{ value: string; label: string }>;
    onChange: (value: string) => void;
}): HTMLSelectElement {
    const select = document.createElement('select');
    select.className = opts.className;
    select.title = opts.title;
    for (const opt of opts.options) {
        const el = document.createElement('option');
        el.value = opt.value;
        el.textContent = opt.label;
        select.appendChild(el);
    }
    // Never preventDefault on <select> mousedown, or the native menu won't open.
    select.addEventListener?.('mousedown', stopOnly);
    select.addEventListener?.('click', stopOnly);
    select.addEventListener?.('change', () => opts.onChange(select.value));
    return select;
}

/**
 * Attach a left-button window drag lifecycle (`mousemove` / `mouseup` / `blur`)
 * to `element`. Returns a `cancel()` function that cleanly tears down any live
 * drag (invoking `onEnd(false)`).
 */
export function attachWindowDrag(
    element: HTMLElement,
    handlers: {
        onStart: (e: MouseEvent) => void;
        onMove: (e: MouseEvent) => void;
        onEnd: (committed: boolean) => void;
    },
): () => void {
    let cleanup: (() => void) | null = null;

    element.addEventListener?.('mousedown', (e: MouseEvent) => {
        if (e.button !== 0) {
            return;
        }
        e.preventDefault();
        e.stopPropagation();
        cleanup?.();
        handlers.onStart(e);

        const finish = (committed: boolean) => {
            if (typeof window !== 'undefined') {
                window.removeEventListener('mousemove', onMove);
                window.removeEventListener('mouseup', onUp);
                window.removeEventListener('blur', onBlur);
            }
            cleanup = null;
            handlers.onEnd(committed);
        };
        const onMove = (ev: MouseEvent) => handlers.onMove(ev);
        const onUp = () => finish(true);
        const onBlur = () => finish(false);

        cleanup = () => finish(false);
        if (typeof window !== 'undefined') {
            window.addEventListener('mousemove', onMove);
            window.addEventListener('mouseup', onUp);
            window.addEventListener('blur', onBlur);
        }
    });

    return () => cleanup?.();
}
