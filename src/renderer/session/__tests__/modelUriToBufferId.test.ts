import { URI } from '@codingame/monaco-vscode-api/vscode/vs/base/common/uri';
import { expect, test } from 'vitest';
import {
    formatPath,
    modelShowsBuffer,
} from '../../components/monaco/monacoHelpers';
import { modelUriToBufferId } from '../sessionEditorBinding';

test.each([
    '/Users/x/ws/song.sl',
    'untitled-1',
    'C:\\Users\\x\\ws\\song.sl',
    'C:\\Users\\x\\ws/songs/a.sl',
    'c:/ws/song.sl',
    '\\\\server\\share\\song.sl',
])('the model of buffer %s gives back its id', (bufferId) => {
    const uri = URI.parse(formatPath(bufferId));
    expect(modelUriToBufferId(uri)).toBe(bufferId);
    expect(modelShowsBuffer({ uri }, bufferId)).toBe(true);
    expect(modelShowsBuffer({ uri }, `${bufferId}x`)).toBe(false);
});
