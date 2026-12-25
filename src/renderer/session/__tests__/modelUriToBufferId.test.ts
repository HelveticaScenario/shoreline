import { URI } from '@codingame/monaco-vscode-api/vscode/vs/base/common/uri';
import { expect, test } from 'vitest';
import {
    formatPath,
    modelShowsBuffer,
} from '../../components/monaco/monacoHelpers';
import {
    getSessionBridgeState,
    modelUriToSessionBufferPath,
    setSessionSnapshot,
} from '../sessionBridge';
import { modelUriToBufferId } from '../sessionEditorBinding';

const SPECIAL_NAMES = [
    'song #2.sl',
    'what?.sl',
    'a%20b.sl',
    '100%.sl',
    '100%/#1?/übung a.sl',
    'set #1.json',
];

test.each([
    '/Users/x/ws/song.sl',
    'untitled-1',
    'C:\\Users\\x\\ws\\song.sl',
    'C:\\Users\\x\\ws/songs/a.sl',
    'c:/ws/song.sl',
    '\\\\server\\share\\song.sl',
    ...SPECIAL_NAMES.map((name) => `/ws/${name}`),
])('the model of buffer %j gives back its id', (bufferId) => {
    const uri = URI.parse(formatPath(bufferId));
    expect(modelUriToBufferId(uri)).toBe(bufferId);
    expect(modelShowsBuffer({ uri }, bufferId)).toBe(true);
    expect(modelShowsBuffer({ uri }, `${bufferId}x`)).toBe(false);
});

test.each(SPECIAL_NAMES)(
    'the model of session file %j gives back its path',
    (name) => {
        const { snapshot } = getSessionBridgeState();
        setSessionSnapshot({
            ...snapshot,
            status: 'connected',
            workspaceRoot: '/ws',
        });
        const uri = URI.parse(formatPath(`/ws/${name}`));
        expect(modelUriToSessionBufferPath(uri)).toBe(name);
        setSessionSnapshot(snapshot);
    },
);
