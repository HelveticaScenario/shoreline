// @vitest-environment jsdom

/**
 * Invariant: the "Saved" banner only ever describes the drawing on screen. A
 * save still in flight when the settings or the save path change reports
 * nothing when it lands.
 */

import { act, createElement } from 'react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { mount } from '../../__tests__/mount';

type Written = { success: true } | { success: false; error: string };

const api = vi.hoisted(() => ({
    command: null as null | ((a: { command: string; path?: string }) => void),
    writes: [] as ((written: Written) => void)[],
}));

vi.mock('./TraceTool.css', () => ({}));
vi.mock('../../electronAPI', () => ({
    default: {
        clipboard: { writeText: () => Promise.resolve() },
        filesystem: {
            writeFile: () =>
                new Promise<Written>((resolve) => api.writes.push(resolve)),
        },
        onContextMenuCommand: (
            listener: (a: { command: string; path?: string }) => void,
        ) => {
            api.command = listener;
            return () => {
                api.command = null;
            };
        },
    },
}));
vi.mock('./drawPreview', () => ({
    drawTrace: () => {},
    playFrames: () => () => {},
    prepareCanvas: () => null,
}));
vi.mock('./useSource', () => ({
    useSource: () => ({
        duration: null,
        error: null,
        setTime: () => {},
        still: null,
        time: 0,
    }),
}));
vi.mock('./useClipTrace', () => ({
    useClipTrace: () => ({ error: null, traced: null }),
}));
vi.mock('./useTraceSession', () => ({
    useTraceSession: () => ({
        error: null,
        isCurrent: true,
        result: {
            drawnLength: 1,
            elapsedMs: 1,
            jumpLength: 0,
            points: new Float32Array(),
            strokes: 1,
            svg: '<svg/>',
        },
        tracing: false,
    }),
}));
vi.mock('./TraceControls', () => ({
    TraceControls: ({ onChange }: { onChange: (next: object) => void }) =>
        createElement(
            'button',
            { className: 'test-retune', onClick: () => onChange({}) },
            'Retune',
        ),
}));

import { TraceTool } from './TraceTool';

function openDialog(): HTMLElement {
    const container = mount(createElement(TraceTool));
    act(() => api.command!({ command: 'trace', path: 'pics/cat.png' }));
    return container;
}

function click(container: HTMLElement, selector: string) {
    act(() => container.querySelector<HTMLElement>(selector)!.click());
}

function typeSavePath(container: HTMLElement, value: string) {
    const input = container.querySelector<HTMLInputElement>(
        'input[aria-label="Save as"]',
    )!;
    act(() => {
        Object.getOwnPropertyDescriptor(
            HTMLInputElement.prototype,
            'value',
        )!.set!.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
}

async function finishWrite(written: Written) {
    await act(async () => {
        api.writes.shift()!(written);
        await Promise.resolve();
    });
}

beforeEach(() => {
    api.writes = [];
});

describe('trace dialog save banner', () => {
    test('a finished save shows where the drawing went', async () => {
        const container = openDialog();
        click(container, '.trace-btn--primary');
        await finishWrite({ success: true });
        expect(container.querySelector('.trace-saved')?.textContent).toContain(
            'Saved /pics/cat.trace.svg',
        );
    });

    test('a save that lands after the settings change shows nothing', async () => {
        const container = openDialog();
        click(container, '.trace-btn--primary');
        click(container, '.test-retune');
        await finishWrite({ success: true });
        expect(container.querySelector('.trace-saved')).toBeNull();
    });

    test('a save that lands after the save path changes shows nothing', async () => {
        const container = openDialog();
        click(container, '.trace-btn--primary');
        typeSavePath(container, 'pics/other.svg');
        await finishWrite({ success: false, error: 'Disk full' });
        expect(container.querySelector('.trace-saved')).toBeNull();
        expect(container.textContent).not.toContain('Disk full');
    });
});
