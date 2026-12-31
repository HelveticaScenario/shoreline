// @vitest-environment jsdom

/**
 * Invariant: the path being renamed is absolute (like buffer identity), while
 * workspace file-tree entries carry workspace-relative paths. The tree must
 * resolve entries to absolute paths before comparing, so renaming a file that
 * is not open in any buffer shows the inline rename input on its tree row and
 * commits under the absolute path.
 */

import { act, createElement, type ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { mount } from '../../__tests__/mount';

vi.mock('../FileExplorer.css', () => ({}));
vi.mock('../../electronAPI', () => ({
    default: { showContextMenu: vi.fn() },
}));
vi.mock('../../keybindings/contextKeyBootstrap', () => ({
    bindFileExplorerFocus: () => () => {},
}));

import { FileExplorer } from '../FileExplorer';
import electronAPI from '../../electronAPI';
import type { FileTreeEntry } from '../../../shared/ipcTypes';

const WORKSPACE = '/workspace';

const FILE_TREE: FileTreeEntry[] = [
    {
        children: [
            {
                fileType: 'wav',
                name: 'kick.wav',
                path: 'samples/kick.wav',
                type: 'file',
            },
        ],
        name: 'samples',
        path: 'samples',
        type: 'directory',
    },
    { fileType: 'patch', name: 'song.mjs', path: 'song.mjs', type: 'file' },
];

let container: HTMLElement | null = null;

const HANDLERS = {
    onCloseBuffer: () => {},
    onCreateFile: () => {},
    onKeepBuffer: () => {},
    onMoveEntry: () => {},
    onOpenFile: () => {},
    onRefreshTree: () => {},
    onRenameCancel: () => {},
    onRenameCommit: () => {},
    onSelectBuffer: () => {},
};

function renderExplorer({
    renamingPath = null,
    ...props
}: { renamingPath?: string | null } & Partial<
    ComponentProps<typeof FileExplorer>
> = {}) {
    container = mount(
        createElement(FileExplorer, {
            activeBufferId: undefined,
            buffers: [],
            canMove: true,
            fileTree: FILE_TREE,
            formatLabel: () => '',
            renaming: renamingPath
                ? { inTree: true, path: renamingPath }
                : null,
            renamed: null,
            runningBufferId: null,
            workspaceRoot: WORKSPACE,
            ...HANDLERS,
            ...props,
        }),
    );
}

const rows = () => [
    ...container!.querySelectorAll<HTMLElement>('[role="treeitem"]'),
];
const row = (name: string) =>
    rows().find((el) => el.textContent === name) as HTMLElement;
const names = () => rows().map((el) => el.textContent);
const stored = () =>
    JSON.parse(window.localStorage.getItem('modular_expanded_folders') ?? '[]');
const press = (el: Element, key: string, init: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent('keydown', {
        bubbles: true,
        cancelable: true,
        key,
        ...init,
    });
    act(() => void el.dispatchEvent(event));
    return event;
};
/** The tree above with the folder `samples` listed as `name`. */
const withFolderNamed = (name: string): FileTreeEntry[] => [
    {
        ...FILE_TREE[0],
        children: [{ ...FILE_TREE[0].children![0], path: `${name}/kick.wav` }],
        name,
        path: name,
    },
    FILE_TREE[1],
];

const resizeCallbacks: (() => void)[] = [];

// jsdom lays nothing out, so the virtualized tree gets a fixed size to render
// its rows into.
beforeEach(() => {
    window.localStorage.clear();
    resizeCallbacks.length = 0;
    vi.stubGlobal(
        'ResizeObserver',
        class {
            constructor(callback: () => void) {
                resizeCallbacks.push(callback);
            }
            observe() {}
            disconnect() {}
        },
    );
    for (const [prop, value] of [
        ['offsetWidth', 20],
        ['offsetHeight', 20],
        ['clientWidth', 200],
        ['clientHeight', 400],
    ] as const) {
        vi.spyOn(HTMLElement.prototype, prop, 'get').mockReturnValue(value);
    }
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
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

    test('both lists show the new name before they have the new path', () => {
        renderExplorer({
            buffers: [
                {
                    content: '',
                    dirty: false,
                    filePath: `${WORKSPACE}/song.mjs`,
                    id: 'song',
                    kind: 'file' as const,
                    savedContent: '',
                },
            ],
            formatLabel: (buffer) =>
                buffer.kind === 'file' ? buffer.filePath : '',
            renamed: {
                newPath: `${WORKSPACE}/tune.mjs`,
                path: `${WORKSPACE}/song.mjs`,
            },
        });
        expect(names()).toEqual(['samples', 'tune.mjs']);
        expect(container!.querySelector('.file-name')!.textContent).toBe(
            `${WORKSPACE}/tune.mjs`,
        );
    });
});

describe('workspace-tree folders', () => {
    const folderRow = () =>
        container!
            .querySelector('.tree-folder')!
            .closest<HTMLElement>('[role="treeitem"]')!;

    test('clicking a folder shows its files and remembers it expanded', () => {
        renderExplorer({ renamingPath: null });
        expect(names()).toEqual(['samples', 'song.mjs']);

        act(() => folderRow().click());
        expect(names()).toEqual(['samples', 'kick.wav', 'song.mjs']);
        expect(
            JSON.parse(
                window.localStorage.getItem('modular_expanded_folders')!,
            ),
        ).toEqual(['samples']);
    });

    test('double-clicking a folder toggles it once per click', () => {
        renderExplorer({ renamingPath: null });
        const entry = () => container!.querySelector('.tree-folder')!;
        act(() => {
            entry().dispatchEvent(new MouseEvent('click', { bubbles: true }));
            entry().dispatchEvent(new MouseEvent('click', { bubbles: true }));
            entry().dispatchEvent(
                new MouseEvent('dblclick', { bubbles: true }),
            );
        });
        expect(names()).toEqual(['samples', 'song.mjs']);
    });

    test('a tree mounted while hidden shows its rows once visible', () => {
        const height = vi
            .spyOn(HTMLElement.prototype, 'offsetHeight', 'get')
            .mockReturnValue(0);
        renderExplorer({ renamingPath: null });
        expect(names()).toEqual([]);

        height.mockReturnValue(20);
        act(() => resizeCallbacks.forEach((callback) => callback()));
        expect(names()).toEqual(['samples', 'song.mjs']);
    });

    test('a folder expanded at the last launch opens expanded', () => {
        window.localStorage.setItem(
            'modular_expanded_folders',
            JSON.stringify(['samples']),
        );
        renderExplorer({ renamingPath: null });
        expect(names()).toEqual(['samples', 'kick.wav', 'song.mjs']);
    });
});

describe('workspace-tree while the sidebar is closed', () => {
    test('the tree and its open folders stay as they are', () => {
        renderExplorer();
        act(() => row('samples').click());
        const before = row('kick.wav');

        for (const prop of [
            'offsetWidth',
            'offsetHeight',
            'clientWidth',
            'clientHeight',
        ] as const) {
            vi.spyOn(HTMLElement.prototype, prop, 'get').mockReturnValue(0);
        }
        act(() => resizeCallbacks.forEach((callback) => callback()));
        expect(row('kick.wav')).toBe(before);
    });
});

describe('workspace-tree active file', () => {
    const active = {
        activeBufferId: `${WORKSPACE}/samples/kick.wav`,
        buffers: [
            {
                content: '',
                dirty: false,
                filePath: `${WORKSPACE}/samples/kick.wav`,
                id: 'kick',
                kind: 'file' as const,
                savedContent: '',
            },
        ],
    };

    test('its folder opens without being remembered as expanded', () => {
        renderExplorer(active);
        expect(names()).toEqual(['samples', 'kick.wav', 'song.mjs']);
        expect(stored()).toEqual([]);
        expect(row('kick.wav').getAttribute('aria-selected')).toBe('true');
    });

    test('it is revealed once the listing has it', () => {
        renderExplorer({ ...active, fileTree: [FILE_TREE[1]] });
        renderExplorer(active);
        expect(names()).toEqual(['samples', 'kick.wav', 'song.mjs']);
    });
});

describe('workspace-tree rows', () => {
    test('only folders say whether they are expanded', () => {
        renderExplorer();
        expect(row('samples').getAttribute('aria-expanded')).toBe('false');
        expect(row('song.mjs').hasAttribute('aria-expanded')).toBe(false);
    });

    test('a row is never wider than the tree', () => {
        renderExplorer();
        expect(row('song.mjs').style.minWidth).toBe('0px');
    });
});

describe('workspace-tree keyboard', () => {
    test('Tab is left to the browser, which moves on from the tree', () => {
        renderExplorer();
        act(() => row('song.mjs').focus());
        expect(press(row('song.mjs'), 'Tab').defaultPrevented).toBe(false);
        expect(document.activeElement).toBe(row('song.mjs'));
    });

    test('typing a name in capitals focuses its row', async () => {
        renderExplorer();
        act(() => row('samples').focus());
        press(row('samples'), 'Shift', { shiftKey: true });
        press(row('samples'), 'S', { shiftKey: true });
        press(row('samples'), 'O', { shiftKey: true });
        await act(async () => {});
        expect(document.activeElement).toBe(row('song.mjs'));
    });

    test('Enter opens the focused file', () => {
        const onOpenFile = vi.fn();
        renderExplorer({ onOpenFile });
        act(() => row('song.mjs').focus());
        press(row('song.mjs'), 'Enter');
        expect(onOpenFile).toHaveBeenCalledWith('song.mjs', {
            preview: false,
        });
    });

    test('a row shows the focus while it has it', () => {
        renderExplorer();
        act(() => row('song.mjs').focus());
        expect(container!.querySelector('.focused')?.textContent).toBe(
            'song.mjs',
        );
        act(() => row('song.mjs').blur());
        expect(container!.querySelector('.focused')).toBeNull();
        act(() => row('song.mjs').focus());
        expect(container!.querySelector('.focused')?.textContent).toBe(
            'song.mjs',
        );
    });
});

describe('workspace-tree names that change', () => {
    test('a renamed folder stays open, and is remembered under its new name', () => {
        renderExplorer();
        act(() => row('samples').click());
        renderExplorer({ renamingPath: `${WORKSPACE}/samples` });
        const input = container!.querySelector<HTMLInputElement>(
            '.file-tree .rename-input',
        )!;
        input.value = 'loops';
        press(input, 'Enter');

        renderExplorer({ fileTree: withFolderNamed('loops') });
        expect(names()).toEqual(['loops', 'kick.wav', 'song.mjs']);
        expect(stored()).toEqual(['loops']);
        expect(document.activeElement).toBe(row('loops'));
    });

    test('a name typed for one entry never shows for another', () => {
        const field = () =>
            container!.querySelector<HTMLInputElement>(
                '.file-tree .rename-input',
            );
        const type = (name: string) =>
            act(() => {
                const input = field()!;
                Object.getOwnPropertyDescriptor(
                    HTMLInputElement.prototype,
                    'value',
                )!.set!.call(input, name);
                input.dispatchEvent(new Event('input', { bubbles: true }));
            });
        const renamingPath = `${WORKSPACE}/song.mjs`;
        renderExplorer({ renamingPath });
        type('typed.mjs');

        // The row leaves the list and returns with the rename still running.
        renderExplorer({ fileTree: [FILE_TREE[0]], renamingPath });
        expect(field()).toBeNull();
        renderExplorer({ renamingPath });
        expect(field()!.value).toBe('typed.mjs');

        renderExplorer({ fileTree: [FILE_TREE[0]], renamingPath });
        renderExplorer({ renamingPath: `${WORKSPACE}/samples` });
        expect(field()!.value).toBe('samples');
    });

    test('a file open in both lists is renamed in the one asked', () => {
        const buffers = [
            {
                content: '',
                dirty: false,
                filePath: `${WORKSPACE}/song.mjs`,
                id: 'song',
                kind: 'file' as const,
                savedContent: '',
            },
        ];
        for (const inTree of [true, false]) {
            renderExplorer({
                buffers,
                renaming: { inTree, path: `${WORKSPACE}/song.mjs` },
            });
            const inputs = container!.querySelectorAll('.rename-input');
            expect(inputs).toHaveLength(1);
            expect(inputs[0].closest('.file-tree') !== null).toBe(inTree);
        }
    });
});

describe('workspace-tree drops', () => {
    /** Fires a drag event over `target`, as the browser would. */
    const drag = (type: string, target: Element) => {
        const event = new MouseEvent(type, {
            bubbles: true,
            cancelable: true,
            clientX: 5,
            clientY: 5,
        });
        Object.defineProperty(event, 'dataTransfer', {
            value: {
                dropEffect: 'move',
                effectAllowed: 'all',
                getData: () => '',
                setData: () => {},
                setDragImage: () => {},
                types: [],
            },
        });
        act(() => void target.dispatchEvent(event));
    };
    const entry = (name: string) => row(name).firstElementChild!;
    /** Lets the frame and the timer a drag waits for pass. */
    const settle = () =>
        act(() => new Promise<void>((resolve) => setTimeout(resolve, 40)));
    async function dragOver(name: string, target: () => Element) {
        drag('dragstart', entry(name));
        await settle();
        drag('dragenter', target());
        drag('dragover', target());
        await settle();
    }
    const TREE: FileTreeEntry[] = [
        ...FILE_TREE,
        { children: [], name: 'takes', path: 'takes', type: 'directory' },
    ];
    const highlighted = () =>
        [...container!.querySelectorAll('.drop-target')].map((el) =>
            el.classList.contains('workspace-tree') ? 'root' : el.textContent,
        );

    beforeEach(() => {
        window.localStorage.setItem(
            'modular_expanded_folders',
            JSON.stringify(['samples']),
        );
    });

    test('a drop on a folder lands in it', async () => {
        const onMoveEntry = vi.fn();
        renderExplorer({ fileTree: TREE, onMoveEntry });
        await dragOver('song.mjs', () => entry('takes'));
        expect(highlighted()).toEqual(['takes']);
        drag('drop', entry('takes'));
        expect(onMoveEntry.mock.calls).toEqual([
            ['song.mjs', 'takes/song.mjs'],
        ]);
    });

    test('a drop on a file lands in that file’s folder', async () => {
        const onMoveEntry = vi.fn();
        renderExplorer({ fileTree: TREE, onMoveEntry });
        await dragOver('song.mjs', () => entry('kick.wav'));
        expect(highlighted()).toEqual(['samples', 'kick.wav']);
        drag('drop', entry('kick.wav'));
        expect(onMoveEntry.mock.calls).toEqual([
            ['song.mjs', 'samples/song.mjs'],
        ]);
    });

    test('no drop moves an entry while moving is off', async () => {
        const onMoveEntry = vi.fn();
        renderExplorer({ canMove: false, fileTree: TREE, onMoveEntry });
        await dragOver('song.mjs', () => entry('takes'));
        expect(highlighted()).toEqual([]);
        drag('drop', entry('takes'));
        expect(onMoveEntry).not.toHaveBeenCalled();
    });

    test('a drop below the rows lands in the workspace folder', async () => {
        const onMoveEntry = vi.fn();
        renderExplorer({ fileTree: TREE, onMoveEntry });
        await dragOver('kick.wav', () => row('song.mjs').parentElement!);
        expect(highlighted()).toEqual(['root']);
        drag('drop', row('song.mjs').parentElement!);
        expect(onMoveEntry.mock.calls).toEqual([
            ['samples/kick.wav', 'kick.wav'],
        ]);
        expect(highlighted()).toEqual([]);
    });

    test('the rows still take the pointer while the list scrolls', () => {
        renderExplorer({ fileTree: TREE });
        const list = row('song.mjs').parentElement!;
        const scroller = list.parentElement!;
        scroller.scrollTop = 10;
        act(() => void scroller.dispatchEvent(new Event('scroll')));
        expect(list.style.pointerEvents).toBe('auto');
    });

    test('nothing stays highlighted once the drag leaves the tree', async () => {
        renderExplorer({ fileTree: TREE });
        await dragOver('song.mjs', () => entry('takes'));
        drag('dragleave', entry('takes'));
        await settle();
        expect(highlighted()).toEqual([]);
        drag('dragend', entry('song.mjs'));
    });
});

describe('workspace-tree context menu', () => {
    test('right-clicking an asset opens the file menu for its path', () => {
        window.localStorage.setItem(
            'modular_expanded_folders',
            JSON.stringify(['samples']),
        );
        renderExplorer({ renamingPath: null });

        const asset = [...container!.querySelectorAll('.tree-entry')].find(
            (el) => el.textContent === 'kick.wav',
        )!;
        act(() => {
            asset.dispatchEvent(
                new MouseEvent('contextmenu', { bubbles: true }),
            );
        });

        expect(electronAPI.showContextMenu).toHaveBeenCalledWith(
            expect.objectContaining({
                isWorkspaceFile: true,
                path: 'samples/kick.wav',
                type: 'file',
            }),
        );
    });

    test('the menu key opens the menu of the focused row', () => {
        renderExplorer();
        act(() => {
            row('song.mjs').dispatchEvent(
                new MouseEvent('contextmenu', { bubbles: true }),
            );
        });
        expect(electronAPI.showContextMenu).toHaveBeenCalledWith(
            expect.objectContaining({ path: 'song.mjs' }),
        );
    });
});
