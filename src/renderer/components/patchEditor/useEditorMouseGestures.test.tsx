// @vitest-environment jsdom

import { createElement } from 'react';
import type { editor } from 'monaco-editor';
import { expect, test, vi } from 'vitest';
import { mount, unmount } from '../../__tests__/mount';
import { DOCS_PAGE_SCHEME } from '../../../shared/dsl/docsIndex';

vi.mock('../../electronAPI', () => ({
    default: { onContextMenuCommand: () => () => {} },
}));
vi.mock('../../keybindings/editorMenuItems', () => ({}));
vi.mock('../../keybindings/dispatch', () => ({}));
vi.mock('../monaco/workspacePathDrop', () => ({
    installWorkspacePathDrop: () => ({ dispose() {} }),
}));
vi.mock('../monaco/languageServer/languageClient', () => ({}));

import { useEditorMouseGestures } from './useEditorMouseGestures';

class DefinitionLink {
    getPreviewValue(model: { uri: { scheme: string } }) {
        return `source of ${model.uri.scheme}`;
    }
}

test('Cmd/Ctrl + hover previews the source of a buffer and none of a docs page', () => {
    const link = new DefinitionLink();
    const fakeEditor = {
        getContribution: () => link,
        onContextMenu: () => ({ dispose() {} }),
        onMouseDown: () => ({ dispose() {} }),
    } as unknown as editor.IStandaloneCodeEditor;
    const Host = () => {
        useEditorMouseGestures({
            codeStyle: {} as never,
            dslReady: true,
            editor: fakeEditor,
        });
        return null;
    };
    mount(createElement(Host));
    expect(link.getPreviewValue({ uri: { scheme: 'file' } })).toBe(
        'source of file',
    );
    const docs = { uri: { scheme: DOCS_PAGE_SCHEME } };
    expect(link.getPreviewValue(docs)).toBeUndefined();

    unmount();
    expect(Object.hasOwn(link, 'getPreviewValue')).toBe(false);
});
