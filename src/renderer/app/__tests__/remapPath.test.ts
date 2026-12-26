import { describe, expect, test } from 'vitest';
import { remapPath } from '../remapPath';

describe('remapPath', () => {
    test('the moved entry and everything inside it follow', () => {
        expect(remapPath('/w/a', '/w/a', '/w/b')).toBe('/w/b');
        expect(remapPath('/w/a/x/y.sl', '/w/a', '/w/lib/a')).toBe(
            '/w/lib/a/x/y.sl',
        );
    });

    test('a neighbour stays, whatever its name shares with the entry', () => {
        for (const path of ['/w/ab.sl', '/w/b/x.sl', '/w/c', '/w']) {
            expect(remapPath(path, '/w/a', '/w/z')).toBe(path);
        }
    });

    test('Windows paths match whichever way their separators lean', () => {
        expect(remapPath('C:\\w\\a/x.sl', 'C:\\w/a', 'C:\\w/b')).toBe(
            'C:\\w/b/x.sl',
        );
    });

    test('a backslash elsewhere is part of a name', () => {
        expect(remapPath('/w/a\\x.sl', '/w/a', '/w/b')).toBe('/w/a\\x.sl');
    });
});
