import { expect, test } from 'vitest';
import { parseShoreline } from '@shoreline/lang';

test('the same patch has the same result, unless caching is off', () => {
    const source = 'kick: $saw(1)';
    const result = parseShoreline(source);
    expect(parseShoreline(source)).toBe(result);
    const fresh = parseShoreline(source, { cache: false });
    expect(fresh).not.toBe(result);
    expect(fresh).toEqual(result);
});

test('a strict parse throws the first syntax error', () => {
    expect(() =>
        parseShoreline('kick: $saw(1)\nbass: $saw(', { recover: false }),
    ).toThrow(SyntaxError);
});
