// @vitest-environment jsdom

import { act, createElement } from 'react';
import type { editor } from 'monaco-editor';
import { afterEach, expect, test } from 'vitest';
import { mount } from '../../__tests__/mount';
import { createEditorViewStates } from '../../app/editorViewStates';
import {
    getSessionBridgeState,
    setSessionSnapshot,
} from '../../session/sessionBridge';
import { boundTextModel } from '../../session/__tests__/boundTextModel';
import { useBufferModels } from './useBufferModels';

const solo = getSessionBridgeState().snapshot;
afterEach(() => act(() => setSessionSnapshot(solo)));

/** Show `path` holding `before`, then give the tab the text `after`. */
function reload(path: string, before: string, after: string) {
    const document = boundTextModel(before, `file://${path}.mts`);
    const { model } = document;
    const shown = {
        executeEdits: (_source: string, edits: never[]) =>
            model.pushEditOperations(null, edits, () => null),
        getModel: () => model,
        onDidChangeModel: () => ({ dispose: () => {} }),
        pushUndoStop: () => true,
        restoreViewState: () => {},
        saveViewState: () => null,
    } as unknown as editor.IStandaloneCodeEditor;
    const viewStates = createEditorViewStates();
    function Tab({ value }: { value: string }) {
        useBufferModels({
            currentFile: path,
            editor: shown,
            monaco: null,
            onChange: () => {},
            openFiles: [path],
            tabSize: 4,
            value,
            viewStates,
        });
        return null;
    }
    mount(createElement(Tab, { value: before }));
    mount(createElement(Tab, { value: after }));
    return document;
}

test('during a session, a tab outside its workspace takes an outside change in its doc too', () => {
    act(() =>
        setSessionSnapshot({
            ...solo,
            role: 'host',
            selfId: 'peer-1',
            status: 'connected',
            workspaceRoot: '/workspace',
        }),
    );
    const other = reload('/elsewhere/notes.sl', 'a: $sine(1)', 'a: $sine(2)');
    expect(other.text()).toBe('a: $sine(2)');
    expect(other.docText()).toBe('a: $sine(2)');

    const shared = reload('/workspace/song.sl', 'a: $sine(1)', 'a: $sine(2)');
    expect(shared.docText()).toBe('a: $sine(1)');
});

test('a model with the line endings of Windows gets those of the app', () => {
    const { model } = boundTextModel('a: $sine(1)\r\n', 'file:///w/a.sl.mts');
    const typed: string[] = [];
    function Tab() {
        useBufferModels({
            currentFile: '/w/a.sl',
            editor: {
                executeEdits: () => true,
                getModel: () => model,
                onDidChangeModel: () => ({ dispose: () => {} }),
                pushUndoStop: () => true,
                restoreViewState: () => {},
                saveViewState: () => null,
            } as unknown as editor.IStandaloneCodeEditor,
            monaco: null,
            onChange: (text) => typed.push(text),
            openFiles: ['/w/a.sl'],
            tabSize: 4,
            value: 'a: $sine(1)\n',
            viewStates: createEditorViewStates(),
        });
        return null;
    }
    mount(createElement(Tab));
    expect(model.getValue()).toBe('a: $sine(1)\n');
    expect(typed).toEqual([]);
});
