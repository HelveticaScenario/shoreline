import { describe, expect, it, vi } from 'vitest';
import { keepingLast } from '../keepingLast';

describe('keepingLast', () => {
    const lengths = (limit: number) => {
        const read = vi.fn((text: string) => text.length);
        const lengthOf = keepingLast(limit, read);
        const reads = (...texts: string[]) => {
            read.mockClear();
            texts.forEach((text) => expect(lengthOf(text)).toBe(text.length));
            return read.mock.calls.map(([text]) => text);
        };
        return reads;
    };

    it('reads a text once', () => {
        expect(lengths(2)('a', 'a', 'bb', 'a', 'bb')).toEqual(['a', 'bb']);
    });

    it('forgets the text asked about longest ago', () => {
        const reads = lengths(2);
        expect(reads('a', 'bb', 'a', 'ccc')).toEqual(['a', 'bb', 'ccc']);
        expect(reads('a', 'ccc', 'bb')).toEqual(['bb']);
    });
});
