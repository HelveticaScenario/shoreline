import { expect, test } from 'vitest';
import { chainDeclaration } from '@shoreline/lang';

test('a chain form drops the receiver and keeps the rest as written', () => {
    expect(
        chainDeclaration(
            '$echo<T extends Signal>(input: Collection, time?: T, ...taps: number[]): Collection',
            'Plain',
        ),
    ).toBe('echo<T extends Signal>(time?: T, ...taps: number[]): Plain');
});
