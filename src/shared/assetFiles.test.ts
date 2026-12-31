import { expect, test } from 'vitest';
import { assetKind } from './assetFiles';

test.each(['wav', 'aif', 'aiff', 'flac', 'mp3', 'ogg', 'opus', 'MP3'])(
    'a .%s file is a sample',
    (extension) => {
        expect(assetKind(`/wavs/kick.${extension}`)).toBe('wav');
    },
);

test('a video container is not a sample', () => {
    expect(assetKind('/clips/loop.mp4')).toBe('video');
    expect(assetKind('/clips/loop.ogv')).toBe('video');
});
