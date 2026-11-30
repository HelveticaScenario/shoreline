import { describe, expect, test } from 'vitest';
import { definitionTarget } from './definitionTarget';

const range = (line: number, character: number) => ({
    end: { character: character + 4, line },
    start: { character, line },
});

describe('definitionTarget', () => {
    test('reads a location', () => {
        expect(
            definitionTarget({ range: range(3, 2), uri: 'file:///lib.d.ts' }),
        ).toEqual({ range: range(3, 2), uri: 'file:///lib.d.ts' });
    });

    test('reads the first of several locations', () => {
        expect(
            definitionTarget([
                { range: range(1, 0), uri: 'file:///a.ts' },
                { range: range(9, 0), uri: 'file:///b.ts' },
            ]),
        ).toEqual({ range: range(1, 0), uri: 'file:///a.ts' });
    });

    test('reads a link at the name it declares', () => {
        expect(
            definitionTarget([
                {
                    targetRange: range(4300, 0),
                    targetSelectionRange: range(4311, 16),
                    targetUri: 'file:///lib.d.ts',
                },
            ]),
        ).toEqual({ range: range(4311, 16), uri: 'file:///lib.d.ts' });
    });

    test('reads nothing from no answer', () => {
        expect(definitionTarget(null)).toBeNull();
        expect(definitionTarget([])).toBeNull();
    });
});
