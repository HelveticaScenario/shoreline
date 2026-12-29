// @vitest-environment jsdom

/**
 * Behaviour of the shared UI primitives built on Base UI, including
 * `shoreline.closePanel` Escape routing across nested overlays.
 */

import { act, useRef, useState } from 'react';
import { describe, expect, test, vi } from 'vitest';
import { mount } from '../../__tests__/mount';
import { runSurfaceCommand } from '../../keybindings/surfaceCommands';
import { Button } from './Button';
import { Dialog } from './Dialog';
import { Checkbox, Select } from './Field';
import { SegmentedControl, Tabs } from './SegmentedControl';

function queryByRole(role: string, name?: string): HTMLElement | null {
    const els = [
        ...document.body.querySelectorAll<HTMLElement>(`[role="${role}"]`),
    ];
    if (!name) return els[0] ?? null;
    return (
        els.find((el) => {
            const label = el.getAttribute('aria-label');
            if (label === name) return true;
            const labelledBy = el.getAttribute('aria-labelledby');
            if (labelledBy) {
                return (
                    document.getElementById(labelledBy)?.textContent === name
                );
            }
            return el.textContent?.trim() === name;
        }) ?? null
    );
}

function pressBackdrop() {
    const backdrop = document.body.querySelector('.ui-dialog-backdrop')!;
    act(() => {
        for (const type of [
            'pointerdown',
            'mousedown',
            'pointerup',
            'mouseup',
            'click',
        ]) {
            const Kind = type.startsWith('pointer') ? PointerEvent : MouseEvent;
            backdrop.dispatchEvent(
                new Kind(type, { bubbles: true, button: 0 }),
            );
        }
    });
}

describe('Dialog', () => {
    test('renders title, role, and closes on close button and closePanel command', () => {
        const onClose = vi.fn();
        mount(
            <Dialog open onClose={onClose} title="Engine Health">
                <p>Body copy</p>
            </Dialog>,
        );

        const dialog = queryByRole('dialog');
        expect(dialog).not.toBeNull();
        expect(dialog?.textContent).toContain('Engine Health');
        expect(dialog?.textContent).toContain('Body copy');

        act(() => {
            expect(runSurfaceCommand('shoreline.closePanel', undefined)).toBe(
                true,
            );
        });
        expect(onClose).toHaveBeenCalledTimes(1);

        const closeBtn = document.body.querySelector<HTMLButtonElement>(
            'button[aria-label="Close"]',
        );
        expect(closeBtn).not.toBeNull();
        act(() => closeBtn!.click());
        expect(onClose).toHaveBeenCalledTimes(2);
    });

    test('renders alertdialog and ignores closePanel when non-dismissible', () => {
        const onClose = vi.fn();
        mount(
            <Dialog
                open
                onClose={onClose}
                dismissible={false}
                role="alertdialog"
                title="Audio engine crashed"
            >
                <p>Fatal error</p>
            </Dialog>,
        );

        expect(queryByRole('alertdialog')).not.toBeNull();
        expect(
            document.body.querySelector('button[aria-label="Close"]'),
        ).toBeNull();
        act(() => {
            expect(runSurfaceCommand('shoreline.closePanel', undefined)).toBe(
                false,
            );
        });
        expect(onClose).not.toHaveBeenCalled();
    });
});

test('a dialog focuses the element it is given, then returns focus to where it was', async () => {
    function Harness({ open }: { open: boolean }) {
        const primary = useRef<HTMLButtonElement>(null);
        return (
            <>
                <textarea aria-label="Editor" />
                <Dialog
                    open={open}
                    onClose={() => {}}
                    initialFocus={primary}
                    title="Release Notes"
                >
                    <Button>Later</Button>
                    <Button ref={primary}>Install</Button>
                </Dialog>
            </>
        );
    }

    const container = mount(<Harness open={false} />);
    const editor = container.querySelector('textarea')!;
    editor.focus();
    mount(<Harness open />);
    await vi.waitFor(() =>
        expect(document.activeElement?.textContent).toBe('Install'),
    );
    mount(<Harness open={false} />);
    await vi.waitFor(() => expect(document.activeElement).toBe(editor));
});

describe('Dialog backdrop', () => {
    test.each([
        { closes: 1, name: 'closes a dismissible dialog', props: {} },
        {
            closes: 0,
            name: 'leaves a dialog open that opts out',
            props: { dismissOnBackdrop: false },
        },
        {
            closes: 0,
            name: 'leaves a non-dismissible dialog open',
            props: { dismissible: false },
        },
    ])('a press $name', ({ closes, props }) => {
        const onClose = vi.fn();
        mount(
            <Dialog open onClose={onClose} title="Trace" {...props}>
                <p>Body copy</p>
            </Dialog>,
        );
        pressBackdrop();
        expect(onClose).toHaveBeenCalledTimes(closes);
    });
});

describe('Select', () => {
    test('shows nothing for an empty value that has no option', () => {
        mount(
            <Select
                aria-label="Audio Host"
                value=""
                options={[]}
                onChange={() => {}}
            />,
        );
        expect(queryByRole('combobox', 'Audio Host')!.textContent).toBe('');
    });

    test('resolves empty-string labels, selects flat and grouped options, and fires approach callbacks', () => {
        const onChange = vi.fn();
        const onPointerEnter = vi.fn();
        const onFocus = vi.fn();

        function Harness() {
            const [value, setValue] = useState('');
            return (
                <Select
                    aria-label="Output"
                    value={value}
                    onPointerEnter={onPointerEnter}
                    onFocus={onFocus}
                    onChange={(next) => {
                        setValue(next);
                        onChange(next);
                    }}
                    options={[
                        { label: 'System Default', value: '' },
                        {
                            label: 'Devices',
                            options: [
                                { label: 'Built-in Output', value: 'builtin' },
                                { label: 'Interface', value: 'iface' },
                            ],
                        },
                    ]}
                />
            );
        }

        mount(<Harness />);
        const trigger = queryByRole('combobox', 'Output')!;
        expect(trigger).not.toBeNull();
        expect(trigger.textContent).toBe('System Default');

        act(() => {
            trigger.dispatchEvent(
                new MouseEvent('pointerover', { bubbles: true }),
            );
            trigger.focus();
        });
        expect(onPointerEnter).toHaveBeenCalled();
        expect(onFocus).toHaveBeenCalled();

        act(() => trigger.click());
        const iface = queryByRole('option', 'Interface');
        expect(iface).not.toBeNull();
        act(() => iface!.click());
        expect(onChange).toHaveBeenCalledWith('iface');
        expect(trigger.textContent).toBe('Interface');

        act(() => trigger.click());
        const sysDefault = queryByRole('option', 'System Default');
        expect(sysDefault).not.toBeNull();
        act(() => sysDefault!.click());
        expect(onChange).toHaveBeenCalledWith('');
        expect(trigger.textContent).toBe('System Default');
    });

    test('picking the selected option closes the menu without a change', () => {
        const onChange = vi.fn();
        mount(
            <Select
                aria-label="Output"
                value=""
                onChange={onChange}
                options={[
                    { label: 'System Default', value: '' },
                    { label: 'Interface', value: 'iface' },
                ]}
            />,
        );
        act(() => queryByRole('combobox', 'Output')!.click());
        act(() => queryByRole('option', 'System Default')!.click());
        expect(queryByRole('option')).toBeNull();
        expect(onChange).not.toHaveBeenCalled();
    });

    test('a pick can report the option already selected, and tells the keys held', () => {
        const picks: unknown[] = [];
        mount(
            <Select
                aria-label="Blend"
                value="normal"
                reportsReselect
                onChange={(value, keys) => picks.push([value, keys])}
                options={[
                    { label: 'Normal', value: 'normal' },
                    { label: 'Add', value: 'add' },
                ]}
            />,
        );
        /** Picks `name` as a mouse does, which ends in an event of `type`. */
        const pick = (name: string, type: string, init: MouseEventInit) => {
            act(() => queryByRole('combobox', 'Blend')!.click());
            const option = queryByRole('option', name)!;
            const event = new MouseEvent(type, {
                bubbles: true,
                cancelable: true,
                detail: 1,
                ...init,
            });
            act(() => {
                option.dispatchEvent(
                    new MouseEvent('pointerdown', { bubbles: true }),
                );
                option.dispatchEvent(event);
            });
            return event;
        };
        pick('Normal', 'click', {});
        pick('Add', 'click', { metaKey: true });
        const ctrl = pick('Add', 'contextmenu', { ctrlKey: true });
        expect(ctrl.defaultPrevented).toBe(true);
        expect(queryByRole('option')).toBeNull();
        expect(picks).toEqual([
            ['normal', { ctrlKey: false, metaKey: false }],
            ['add', { ctrlKey: false, metaKey: true }],
            ['add', { ctrlKey: true, metaKey: false }],
        ]);
    });

    test('a menu opened with the pointer can give the focus back to the code', async () => {
        const container = mount(
            <>
                <div className="monaco-editor">
                    <textarea />
                </div>
                <button />
                <Select
                    aria-label="Timebase"
                    returnFocusAfterPress
                    value="20"
                    onChange={() => {}}
                    options={[
                        { label: '20 ms', value: '20' },
                        { label: '50 ms', value: '50' },
                    ]}
                />
            </>,
        );
        const code = container.querySelector('textarea')!;
        const trigger = queryByRole('combobox', 'Timebase')!;
        const pickFrom = async (open: Event) => {
            act(() => {
                trigger.dispatchEvent(open);
                trigger.click();
            });
            await act(async () => queryByRole('option', '50 ms')!.click());
        };

        code.focus();
        await pickFrom(new MouseEvent('pointerdown', { bubbles: true }));
        expect(document.activeElement).toBe(code);

        container.querySelector('button')!.focus();
        await pickFrom(new MouseEvent('pointerdown', { bubbles: true }));
        expect(document.activeElement).toBe(trigger);

        code.focus();
        trigger.focus();
        await pickFrom(new KeyboardEvent('keydown', { bubbles: true }));
        expect(document.activeElement).toBe(trigger);
    });

    test('closePanel closes an open Select before its enclosing Dialog', () => {
        const onDialogClose = vi.fn();
        mount(
            <Dialog open onClose={onDialogClose} title="Module Profile">
                <Select
                    aria-label="Sample rate"
                    value="16"
                    onChange={() => {}}
                    options={[
                        { label: 'Every callback', value: '1' },
                        { label: '1 in 16', value: '16' },
                    ]}
                />
            </Dialog>,
        );

        const trigger = queryByRole('combobox', 'Sample rate')!;
        act(() => trigger.click());
        expect(queryByRole('option', 'Every callback')).not.toBeNull();

        act(() => {
            expect(runSurfaceCommand('shoreline.closePanel', undefined)).toBe(
                true,
            );
        });
        expect(queryByRole('option', 'Every callback')).toBeNull();
        expect(onDialogClose).not.toHaveBeenCalled();
        expect(queryByRole('dialog')).not.toBeNull();

        act(() => {
            expect(runSurfaceCommand('shoreline.closePanel', undefined)).toBe(
                true,
            );
        });
        expect(onDialogClose).toHaveBeenCalledTimes(1);
    });
});

describe('Checkbox', () => {
    test('toggles from the checkbox control and from its wrapping label', () => {
        function Harness() {
            const [checked, setChecked] = useState(false);
            return (
                <Checkbox
                    checked={checked}
                    label="Enable ligatures"
                    onCheckedChange={setChecked}
                />
            );
        }

        const container = mount(<Harness />);
        const box = queryByRole('checkbox')!;
        const label = container.querySelector('label')!;
        expect(box.getAttribute('aria-checked')).toBe('false');

        act(() => box.click());
        expect(box.getAttribute('aria-checked')).toBe('true');

        act(() => label.click());
        expect(box.getAttribute('aria-checked')).toBe('false');
    });
});

describe('Tabs', () => {
    test('marks the active tab and invokes onChange', () => {
        const onChange = vi.fn();
        function Harness() {
            const [tab, setTab] = useState<'editor' | 'audio'>('editor');
            return (
                <Tabs<'editor' | 'audio'>
                    value={tab}
                    onChange={(next) => {
                        setTab(next);
                        onChange(next);
                    }}
                    tabs={[
                        { id: 'editor', label: 'Editor' },
                        { id: 'audio', label: 'Audio' },
                    ]}
                />
            );
        }

        mount(<Harness />);
        const editorTab = queryByRole('tab', 'Editor')!;
        const audioTab = queryByRole('tab', 'Audio')!;
        expect(editorTab.getAttribute('aria-selected')).toBe('true');
        expect(audioTab.getAttribute('aria-selected')).toBe('false');

        act(() => audioTab.click());
        expect(onChange).toHaveBeenCalledWith('audio');
        expect(editorTab.getAttribute('aria-selected')).toBe('false');
        expect(audioTab.getAttribute('aria-selected')).toBe('true');
    });
});

describe('SegmentedControl', () => {
    test('switches on unselected click and stays selected when clicking the active segment', () => {
        const onChange = vi.fn();
        function Harness() {
            const [mode, setMode] = useState<'host' | 'join'>('host');
            return (
                <SegmentedControl<'host' | 'join'>
                    ariaLabel="Session mode"
                    value={mode}
                    onChange={(next) => {
                        setMode(next);
                        onChange(next);
                    }}
                    options={[
                        { label: 'Host', value: 'host' },
                        { label: 'Join', value: 'join' },
                    ]}
                />
            );
        }

        const container = mount(<Harness />);
        const [hostBtn, joinBtn] = [
            ...container.querySelectorAll<HTMLButtonElement>('button'),
        ];
        expect(hostBtn.getAttribute('aria-pressed')).toBe('true');
        expect(joinBtn.getAttribute('aria-pressed')).toBe('false');

        act(() => hostBtn.click());
        expect(hostBtn.getAttribute('aria-pressed')).toBe('true');
        expect(onChange).not.toHaveBeenCalled();

        act(() => joinBtn.click());
        expect(onChange).toHaveBeenCalledWith('join');
        expect(hostBtn.getAttribute('aria-pressed')).toBe('false');
        expect(joinBtn.getAttribute('aria-pressed')).toBe('true');
    });
});
