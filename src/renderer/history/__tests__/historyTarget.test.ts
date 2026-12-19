import { describe, expect, test } from 'vitest';

import type { EditorBuffer } from '../../types/editor';
import { historyTargetOf } from '../historyTarget';

const file = (filePath: string): EditorBuffer => ({
    content: '',
    dirty: false,
    filePath,
    id: filePath,
    kind: 'file',
    savedContent: '',
});
const buffers: EditorBuffer[] = [
    file('/ws/song.sl'),
    file('/elsewhere/loose.sl'),
    { content: '', dirty: true, id: 'untitled-1', kind: 'untitled' },
];

describe('historyTargetOf', () => {
    test.each([
        ['/ws/song.sl', { filePath: '/ws/song.sl', kind: 'file' }],
        ['/elsewhere/loose.sl', { kind: 'outside' }],
        ['untitled-1', { kind: 'untitled' }],
        [undefined, { kind: 'none' }],
    ])('%s', (active, expected) => {
        expect(historyTargetOf(buffers, active, '/ws')).toEqual(expected);
    });

    test('a file is outside while no workspace is open', () => {
        expect(historyTargetOf(buffers, '/ws/song.sl', null)).toEqual({
            kind: 'outside',
        });
    });
});
