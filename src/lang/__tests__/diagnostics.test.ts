import { expect, test } from 'vitest';
import { firstNewError } from '@shoreline/lang';

const firstNew = (known: string[], errors: string[]) =>
    firstNewError(known, errors, (error) => error);

test.each([
    ['nothing', [], [], undefined],
    ['the same errors in another order', ['a', 'b'], ['b', 'a'], undefined],
    ['fewer errors', ['a', 'b', 'a'], ['a'], undefined],
    ['another error', ['a'], ['a', 'b'], 'b'],
    ['another error for one that is gone', ['a'], ['b'], 'b'],
    ['a second copy of an error', ['a'], ['a', 'a'], 'a'],
    ['a third copy of an error', ['a', 'b', 'a'], ['a', 'a', 'b', 'a'], 'a'],
])('the new error among %s', (_name, known, errors, expected) => {
    expect(firstNew(known, errors)).toBe(expected);
});
