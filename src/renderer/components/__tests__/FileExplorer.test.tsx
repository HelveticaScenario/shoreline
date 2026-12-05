// @vitest-environment jsdom

/**
 * Invariant: renamingPath is an absolute path (like buffer identity), while
 * workspace file-tree entries carry workspace-relative paths. The tree must
 * resolve entries to absolute paths before comparing, so renaming a file that
 * is not open in any buffer shows the inline rename input on its tree row and
 * commits under the absolute path.
 */

import { act, createElement } from 'react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { mount } from '../../__tests__/mount';

vi.mock('../FileExplorer.css', () => ({}));
vi.mock('../../electronAPI', () => ({
    default: { showContextMenu: vi.fn() },
}));
vi.mock('../../keybindings/contextKeyBootstrap', () => ({
    bindFileExplorerFocus: () => () => {},
}));

import { FileExplorer } from '../FileExplorer';
import type { FileTreeEntry } from '../../../shared/ipcTypes';

const WORKSPACE = '/workspace';

const FILE_TREE: FileTreeEntry[] = [
    { fileType: 'patch', name: 'song.mjs', path: 'song.mjs', type: 'file' },
];

let container: HTMLElement | null = null;

function renderExplorer(props: {
    renamingPath: string | null;
    onRenameCommit?: (path: string, newName: string) => void;
}) {
    container = mount(
        createElement(FileExplorer, {
            activeBufferId: undefined,
            buffers: [],
            fileTree: FILE_TREE,
            formatLabel: () => '',
            onCloseBuffer: () => {},
            onCreateFile: () => {},
            onKeepBuffer: () => {},
            onOpenFile: () => {},
            onRefreshTree: () => {},
            onRenameCancel: () => {},
            onRenameCommit: props.onRenameCommit ?? (() => {}),
            onSelectBuffer: () => {},
            renamingPath: props.renamingPath,
            runningBufferId: null,
            workspaceRoot: WORKSPACE,
        }),
    );
}

beforeEach(() => {
    window.localStorage.clear();
});

describe('workspace-tree rename', () => {
    test('an unopened file whose absolute path is being renamed shows the rename input', () => {
        renderExplorer({ renamingPath: `${WORKSPACE}/song.mjs` });

        const input = container!.querySelector<HTMLInputElement>(
            '.file-tree .rename-input',
        );
        expect(input).not.toBeNull();
        expect(input!.defaultValue).toBe('song.mjs');
    });

    test('no rename input appears while nothing is being renamed', () => {
        renderExplorer({ renamingPath: null });
        expect(container!.querySelector('.rename-input')).toBeNull();
    });

    test('committing the rename passes the file’s absolute path', () => {
        const onRenameCommit = vi.fn();
        renderExplorer({
            onRenameCommit,
            renamingPath: `${WORKSPACE}/song.mjs`,
        });

        const input = container!.querySelector<HTMLInputElement>(
            '.file-tree .rename-input',
        )!;
        input.value = 'renamed.mjs';
        act(() => {
            input.dispatchEvent(
                new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' }),
            );
        });

        expect(onRenameCommit).toHaveBeenCalledWith(
            `${WORKSPACE}/song.mjs`,
            'renamed.mjs',
        );
    });
});
