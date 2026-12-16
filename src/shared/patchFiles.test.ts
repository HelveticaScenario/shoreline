import { describe, expect, it } from 'vitest';
import { isPatchPath, isSl2Path, patchExtension } from './patchFiles';

describe('isPatchPath', () => {
    it('accepts patch extensions, case-insensitively', () => {
        expect(isPatchPath('foo.sl')).toBe(true);
        expect(isPatchPath('foo.sl2')).toBe(true);
        expect(isPatchPath('foo.js')).toBe(true);
        expect(isPatchPath('foo.mjs')).toBe(true);
        expect(isPatchPath('/abs/Path/Bar.MJS')).toBe(true);
        expect(isPatchPath('/abs/Path/Bar.SL')).toBe(true);
        expect(isPatchPath('/abs/Path/Bar.SL2')).toBe(true);
    });

    it('rejects non-patch files', () => {
        expect(isPatchPath('keybindings.json')).toBe(false);
        expect(isPatchPath('sample.wav')).toBe(false);
        expect(isPatchPath('README.md')).toBe(false);
        expect(isPatchPath('mjs')).toBe(false);
        expect(isPatchPath('sl')).toBe(false);
        expect(isPatchPath('sl2')).toBe(false);
    });
});

describe('patchExtension', () => {
    it('returns the extension as the path spells it', () => {
        expect(patchExtension('/w/song.sl')).toBe('.sl');
        expect(patchExtension('/w/song.sl2')).toBe('.sl2');
        expect(patchExtension('/w/Song.MJS')).toBe('.MJS');
        expect(patchExtension('/w/kick.wav')).toBeUndefined();
    });
});

describe('isSl2Path', () => {
    it('matches only .sl2 case-insensitively', () => {
        expect(isSl2Path('foo.sl2')).toBe(true);
        expect(isSl2Path('/w/Song.SL2')).toBe(true);
        expect(isSl2Path('foo.sl')).toBe(false);
        expect(isSl2Path('foo.js')).toBe(false);
    });
});
