import { describe, expect, test } from 'vitest';
import { DOCS_EXAMPLE_ROOT, isVisibleFrom } from '../docsExampleFiles';

const example = (n: number) => `${DOCS_EXAMPLE_ROOT}${n}.mts`;
const buffer = 'file:///song.sl.mts';
const lib = 'file:///modular/dsl-lib.d.ts';

describe('isVisibleFrom', () => {
    test('an example sees itself and the lib', () => {
        expect(isVisibleFrom(example(1), example(1))).toBe(true);
        expect(isVisibleFrom(example(1), lib)).toBe(true);
        expect(isVisibleFrom(example(1), example(2))).toBe(false);
        expect(isVisibleFrom(example(1), buffer)).toBe(false);
    });

    test('a buffer sees buffers and the lib, never an example', () => {
        expect(isVisibleFrom(buffer, 'file:///other.sl.mts')).toBe(true);
        expect(isVisibleFrom(buffer, lib)).toBe(true);
        expect(isVisibleFrom(buffer, example(1))).toBe(false);
    });
});
