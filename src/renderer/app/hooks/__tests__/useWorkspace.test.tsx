// @vitest-environment jsdom

import { act, createElement } from 'react';
import { expect, test, vi } from 'vitest';
import { mount } from '../../../__tests__/mount';

const api = vi.hoisted(() => ({
    filesystem: {
        getWorkspace: vi.fn(async () => null),
        listFiles: vi.fn(),
        onTreeChange: vi.fn(() => () => {}),
    },
}));
vi.mock('../../../electronAPI', () => ({ default: api }));

import { useWorkspace } from '../useWorkspace';

test('a refresh ends once the tree is as new as it asked for', async () => {
    const hook = {
        current: null as unknown as ReturnType<typeof useWorkspace>,
    };
    function Probe() {
        hook.current = useWorkspace();
        return null;
    }
    mount(createElement(Probe));
    await act(async () => {});

    const answers: ((names: string[]) => void)[] = [];
    api.filesystem.listFiles.mockImplementation(
        () => new Promise((resolve) => answers.push(resolve)),
    );
    let ended = false;
    act(() => {
        void hook.current.refreshFileTree().then(() => (ended = true));
        void hook.current.refreshFileTree();
    });
    await act(async () => answers[0](['first']));
    expect(ended).toBe(false);
    expect(hook.current.fileTree).toEqual([]);
    await act(async () => answers[1](['second']));
    expect(ended).toBe(true);
    expect(hook.current.fileTree).toEqual(['second']);
});
