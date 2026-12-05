import { expect, test } from 'vitest';
import type { FileTreeEntry } from '../../shared/ipcTypes';
import { workspaceAssets } from '../workspaceAssets';

const file = (
    path: string,
    fileType: FileTreeEntry['fileType'],
): FileTreeEntry => ({
    fileType,
    name: path.split('/').at(-1)!,
    path,
    type: 'file',
});

test('lists every asset in the tree, with the voices of its .syx files', () => {
    const asked: string[][] = [];
    const assets = workspaceAssets(
        [
            {
                children: [
                    file('kit/kick.wav', 'wav'),
                    file('kit/logo.png', 'image'),
                ],
                name: 'kit',
                path: 'kit',
                type: 'directory',
            },
            file('bass.syx', 'syx'),
            file('broken.syx', 'syx'),
            file('clip.mp4', 'video'),
            file('song.sl', 'patch'),
        ],
        (paths) => {
            asked.push(paths);
            return [{ names: ['BASS 1'], path: '/bass.syx' }];
        },
    );

    expect(asked).toEqual([['/bass.syx', '/broken.syx']]);
    expect(assets).toEqual([
        { kind: 'wav', path: '/kit/kick.wav' },
        { kind: 'image', path: '/kit/logo.png' },
        { kind: 'syx', path: '/bass.syx', voices: ['BASS 1'] },
        { kind: 'syx', path: '/broken.syx' },
        { kind: 'video', path: '/clip.mp4' },
    ]);
});
