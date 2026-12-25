import { describe, expect, test } from 'vitest';
import type { ScopeTimebase } from '../../shared/dsl/scopeConstants';
import {
    parseRangeValue,
    parseTimebaseValue,
    rangeOption,
    timebaseOption,
} from './scopeScale';

describe('scope scale menus', () => {
    test.each<ScopeTimebase>([1, 35, 500, 2000, 'beat', 'bar'])(
        'the timebase %s reads back from its option',
        (timebase) => {
            const { value } = timebaseOption(timebase);
            expect(parseTimebaseValue(value)).toBe(timebase);
        },
    );

    test('a size keeps the polarity, and a lopsided range keeps both ends', () => {
        expect(parseRangeValue('2', true)).toEqual([-2, 2]);
        expect(parseRangeValue('2', false)).toEqual([0, 2]);
        const { value } = rangeOption([-2, 5]);
        expect(parseRangeValue(value, true)).toEqual([-2, 5]);
    });

    test('the smallest range keeps a size the patch can hold', () => {
        expect(rangeOption([0, 0.004]).magnitude).toBe(0.01);
    });
});
