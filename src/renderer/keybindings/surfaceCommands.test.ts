// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { editor } from 'monaco-editor';
import type { KeybindingOverride } from '../../shared/ipcTypes';
import { DEFAULT_KEYMAP } from './defaultKeymap';
import { setActiveEditor } from './dispatch';
import { installKeymap, mergeKeymap } from './keymap';
import { bindSurfaceCommands, runSurfaceCommand } from './surfaceCommands';

let surface: HTMLDivElement;
const disposers: (() => void)[] = [];

beforeEach(() => {
    surface = document.createElement('div');
    document.body.append(surface);
});

afterEach(() => {
    disposers.splice(0).forEach((dispose) => dispose());
    document.body.replaceChildren();
    setActiveEditor(null);
});

/** A focusable element of `tag` in `parent`, holding the focus. */
function focusIn(parent: Element, tag = 'button', type?: string): HTMLElement {
    const element = document.createElement(tag);
    if (type) {
        element.setAttribute('type', type);
    }
    parent.append(element);
    element.focus();
    return element;
}

function bind(
    element: Element,
    commands: Parameters<typeof bindSurfaceCommands>[1],
) {
    disposers.push(bindSurfaceCommands(element, commands));
}

describe('runSurfaceCommand', () => {
    test('runs the command of the surface holding the focus', () => {
        const undo = vi.fn(() => true);
        bind(surface, { undo });
        focusIn(surface);
        expect(runSurfaceCommand('undo', 1)).toBe(true);
        expect(undo).toHaveBeenCalledWith(1);
        expect(runSurfaceCommand('redo', undefined)).toBe(false);
    });

    test('the innermost surface that has a command runs it', () => {
        const outer = vi.fn(() => true);
        const inner = vi.fn(() => true);
        const nested = document.createElement('div');
        surface.append(nested);
        bind(surface, { redo: outer, undo: outer });
        bind(nested, { undo: inner });
        focusIn(nested);
        runSurfaceCommand('undo', undefined);
        runSurfaceCommand('redo', undefined);
        expect(inner).toHaveBeenCalledOnce();
        expect(outer).toHaveBeenCalledOnce();
    });

    test('a command that declines leaves the key alone', () => {
        bind(surface, { undo: () => false });
        focusIn(surface);
        expect(runSurfaceCommand('undo', undefined)).toBe(false);
    });

    test.each([
        ['input', 'text'],
        ['input', undefined],
        ['textarea', undefined],
    ])('typing in a %s %s keeps its own keys', (tag, type) => {
        const undo = vi.fn(() => true);
        bind(surface, { undo });
        focusIn(surface, tag, type);
        expect(runSurfaceCommand('undo', undefined)).toBe(false);
        expect(undo).not.toHaveBeenCalled();
    });

    test('a slider is no text field', () => {
        const undo = vi.fn(() => true);
        bind(surface, { undo });
        focusIn(surface, 'input', 'range');
        expect(runSurfaceCommand('undo', undefined)).toBe(true);
    });

    test('nothing runs once the focus leaves, or the surface unbinds', () => {
        const undo = vi.fn(() => true);
        const unbind = bindSurfaceCommands(surface, { undo });
        focusIn(document.body);
        expect(runSurfaceCommand('undo', undefined)).toBe(false);
        focusIn(surface);
        unbind();
        expect(runSurfaceCommand('undo', undefined)).toBe(false);
        expect(undo).not.toHaveBeenCalled();
    });
});

describe('through the keymap', () => {
    /** Presses `key` on the focused element; whether a binding took it. */
    function press(key: string, init: KeyboardEventInit = {}): boolean {
        const event = new KeyboardEvent('keydown', {
            bubbles: true,
            cancelable: true,
            key,
            ...init,
        });
        document.activeElement!.dispatchEvent(event);
        return event.defaultPrevented;
    }

    function install(
        platform: 'darwin' | 'other',
        overrides: KeybindingOverride[] = [],
    ) {
        const { dispose } = installKeymap(
            mergeKeymap(DEFAULT_KEYMAP, overrides, platform),
            window,
        );
        disposers.push(dispose);
    }

    test('a binding of the user reaches a surface', () => {
        const undo = vi.fn(() => true);
        bind(surface, { undo });
        focusIn(surface);
        install('darwin', [{ command: 'undo', key: 'ctrl+alt+u' }]);
        expect(press('u', { altKey: true, code: 'KeyU', ctrlKey: true })).toBe(
            true,
        );
        expect(undo).toHaveBeenCalledOnce();
    });

    test.each(['darwin', 'other'] as const)(
        "? shows a panel's shortcuts, with or without Shift, on %s",
        (platform) => {
            const toggle = vi.fn(() => true);
            bind(surface, { 'shoreline.liveUi.toggleShortcuts': toggle });
            focusIn(surface);
            install(platform);
            expect(press('?', { shiftKey: true })).toBe(true);
            expect(press('?')).toBe(true);
            expect(toggle).toHaveBeenCalledTimes(2);
        },
    );

    test('a Live UI key never reaches the editor', () => {
        const trigger = vi.fn();
        setActiveEditor({
            hasTextFocus: () => true,
            trigger,
        } as unknown as editor.IStandaloneCodeEditor);
        focusIn(document.body);
        install('darwin');
        for (const key of ['Backspace', 'Delete', 'Escape']) {
            expect(press(key), key).toBe(false);
        }
        expect(press('?', { shiftKey: true })).toBe(false);
        expect(press('?')).toBe(false);
        expect(trigger).not.toHaveBeenCalled();
    });
});
