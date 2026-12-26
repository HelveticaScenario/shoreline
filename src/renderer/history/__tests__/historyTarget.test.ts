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
    file('/app/keybindings.json'),
    { content: '', dirty: true, id: 'untitled-1', kind: 'untitled' },
];

describe('historyTargetOf', () => {
    test.each([
        ['/ws/song.sl', '/ws/song.sl'],
        ['/app/keybindings.json', null],
        ['untitled-1', 'untitled-1'],
        [undefined, null],
    ])('%s', (active, expected) => {
        expect(historyTargetOf(buffers, active)).toBe(expected);
    });
});
