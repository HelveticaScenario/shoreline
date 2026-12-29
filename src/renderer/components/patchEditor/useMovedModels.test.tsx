// @vitest-environment jsdom

import { createElement } from 'react';
import type { editor } from 'monaco-editor';
import { expect, test, vi } from 'vitest';
import { mount } from '../../__tests__/mount';
import { realTextModel } from '../../app/__tests__/textModel';

vi.mock('../monaco/patchLanguage', () => ({
    bufferLanguage: () => 'shoreline',
}));

import { createModelAnchors } from '../../app/modelAnchors';
import type { BufferMove } from '../../app/bufferState';
import type { Monaco } from '../../hooks/useCustomMonaco';
import { formatPath } from '../monaco/monacoHelpers';
import { useMovedModels } from './useMovedModels';

/** The models of the open buffers, by uri. */
const models = new Map<string, editor.ITextModel>();
const monaco = {
    editor: {
        createModel: (text: string, _language: string, uri: string) => {
            const { model } = realTextModel(text, uri);
            models.set(uri, model);
            return model;
        },
        getModel: (uri: string) => models.get(uri) ?? null,
    },
    Uri: { parse: (uri: string) => uri },
} as unknown as Monaco;

const modelAt = (path: string) => models.get(formatPath(path))!;

function Editor(props: { openFiles: string[]; moves: readonly BufferMove[] }) {
    useMovedModels({ monaco, ...props });
    return null;
}

test('a moved buffer keeps its text and everything anchored in it', () => {
    const text = 'const x = $saw(1)';
    monaco.editor.createModel(
        text,
        'shoreline',
        formatPath('/w/a.sl') as never,
    );
    const anchors = createModelAnchors(modelAt('/w/a.sl'), [
        { column: 11, line: 1 },
    ]);
    const move = { from: '/w/a.sl', to: '/w/lib/a.sl' };

    mount(createElement(Editor, { moves: [], openFiles: ['/w/a.sl'] }));
    mount(createElement(Editor, { moves: [move], openFiles: ['/w/lib/a.sl'] }));

    const moved = modelAt('/w/lib/a.sl');
    expect(moved.getValue()).toBe(text);
    expect(anchors.model).toBe(moved);
    moved.pushEditOperations(
        null,
        [
            {
                range: {
                    endColumn: 1,
                    endLineNumber: 1,
                    startColumn: 1,
                    startLineNumber: 1,
                },
                text: '  ',
            },
        ],
        () => null,
    );
    expect(anchors.offsetOf(0)).toBe(12);
});
