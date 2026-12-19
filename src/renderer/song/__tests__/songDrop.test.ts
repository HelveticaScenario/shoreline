// @vitest-environment jsdom
import type { editor } from 'monaco-editor';
import { describe, expect, test, vi } from 'vitest';
import type { HistoryRow } from '../../../shared/historyTypes';
import { realTextModel } from '../../app/__tests__/textModel';
import {
    bindSongDrop,
    CUE_DRAG_TYPE,
    cueRefOf,
    insertCue,
    setCueDragData,
} from '../songDrop';

const SCRIPT = `scope('bass');

export async function arrange() {
    await cue('intro', { bars: 4 });

}
`;

const lineOf = (text: string, n: number) => text.split('\n')[n - 1];

describe('insertCue', () => {
    test('puts a cue before a line of code, at its indentation', () => {
        const { model, text } = realTextModel(SCRIPT);
        const end = insertCue(model, 4, 'drop-a');
        expect(lineOf(text(), 4)).toBe("    await cue('drop-a', { bars: 8 });");
        expect(lineOf(text(), 5)).toBe("    await cue('intro', { bars: 4 });");
        expect(end).toEqual({ column: 38, lineNumber: 4 });
    });

    test('fills a blank line, indented as the block around it', () => {
        const { model, text } = realTextModel(SCRIPT);
        insertCue(model, 5, 'drop-a');
        expect(text().split('\n')).toHaveLength(SCRIPT.split('\n').length);
        expect(lineOf(text(), 5)).toBe("    await cue('drop-a', { bars: 8 });");
    });

    test('one step in on the line that closes a block', () => {
        const { model, text } = realTextModel(SCRIPT);
        insertCue(model, 6, 'outro');
        expect(lineOf(text(), 6)).toBe("    await cue('outro', { bars: 8 });");
        expect(lineOf(text(), 7)).toBe('}');
    });

    test('one step in after a line that opens a block, at the end', () => {
        const { model, text } = realTextModel(
            'export async function arrange() {\n',
        );
        insertCue(model, 2, 'intro');
        expect(text()).toBe(
            "export async function arrange() {\n    await cue('intro', { bars: 8 });",
        );
    });

    test('is one undo step', () => {
        const { model, text, undo } = realTextModel(SCRIPT);
        insertCue(model, 4, 'drop-a');
        insertCue(model, 4, 'drop-b');
        undo();
        expect(text()).toContain('drop-a');
        expect(text()).not.toContain('drop-b');
        undo();
        expect(text()).toBe(SCRIPT);
    });

    test('quotes a ref that holds a quote', () => {
        const { model, text } = realTextModel(SCRIPT);
        insertCue(model, 4, "Dan's drop");
        expect(lineOf(text(), 4)).toBe(
            '    await cue("Dan\'s drop", { bars: 8 });',
        );
    });
});

const row = (over: Partial<HistoryRow>): HistoryRow => ({
    facets: [],
    id: 'n-42',
    kind: 'update',
    labels: [],
    parents: [],
    scenes: [],
    starred: false,
    ts: 0,
    ...over,
});

describe('cueRefOf', () => {
    test('a row with a scene cues its first scene', () => {
        expect(cueRefOf(row({ scenes: ['drop-a', 'drop-b'] }))).toBe('drop-a');
    });

    test('a row without one cues its node', () => {
        expect(cueRefOf(row({}))).toBe('n-42');
    });
});

/** A drag's data, as the browser carries it. */
function transfer(data: Record<string, string>) {
    return {
        dropEffect: 'none',
        effectAllowed: 'all',
        getData: (type: string) => data[type] ?? '',
        setData: (type: string, value: string) => {
            data[type] = value;
        },
        get types() {
            return Object.keys(data);
        },
    } as unknown as DataTransfer;
}

function dragEvent(type: string, dataTransfer: DataTransfer) {
    const event = new Event(type, { bubbles: true, cancelable: true });
    return Object.assign(event, { clientX: 10, clientY: 20, dataTransfer });
}

function songEditor(text: string, line: number) {
    const real = realTextModel(text);
    const host = document.createElement('div');
    const inner = document.createElement('div');
    host.append(inner);
    const innerDrop = vi.fn();
    inner.addEventListener('drop', innerDrop);
    const ed = {
        focus: vi.fn(),
        getModel: () => real.model,
        getTargetAtClientPoint: vi.fn(() => ({
            position: { column: 1, lineNumber: line },
        })),
        setPosition: vi.fn(),
    };
    const unbind = bindSongDrop(
        host,
        ed as unknown as editor.IStandaloneCodeEditor,
    );
    return { ed, inner, innerDrop, real, unbind };
}

describe('bindSongDrop', () => {
    test('a dragged scene drops as a cue at the line under the pointer', () => {
        const { ed, inner, innerDrop, real } = songEditor(SCRIPT, 4);
        const data = transfer({});
        setCueDragData(data, 'drop-a');
        const over = dragEvent('dragover', data);
        inner.dispatchEvent(over);
        expect(over.defaultPrevented).toBe(true);
        expect(data.dropEffect).toBe('copy');
        const drop = dragEvent('drop', data);
        inner.dispatchEvent(drop);
        expect(drop.defaultPrevented).toBe(true);
        expect(innerDrop).not.toHaveBeenCalled();
        expect(ed.getTargetAtClientPoint).toHaveBeenCalledWith(10, 20);
        expect(lineOf(real.text(), 4)).toBe(
            "    await cue('drop-a', { bars: 8 });",
        );
        expect(ed.setPosition).toHaveBeenCalledWith({
            column: 38,
            lineNumber: 4,
        });
    });

    test('other drags are the editor’s own', () => {
        const { inner, innerDrop, real } = songEditor(SCRIPT, 4);
        const data = transfer({ 'text/plain': 'hello' });
        const over = dragEvent('dragover', data);
        inner.dispatchEvent(over);
        expect(over.defaultPrevented).toBe(false);
        inner.dispatchEvent(dragEvent('drop', data));
        expect(innerDrop).toHaveBeenCalled();
        expect(real.text()).toBe(SCRIPT);
    });

    test('takes no drops once unbound', () => {
        const { inner, real, unbind } = songEditor(SCRIPT, 4);
        unbind();
        inner.dispatchEvent(
            dragEvent('drop', transfer({ [CUE_DRAG_TYPE]: 'drop-a' })),
        );
        expect(real.text()).toBe(SCRIPT);
    });
});
