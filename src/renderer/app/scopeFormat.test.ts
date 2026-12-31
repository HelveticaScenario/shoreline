import { expect, it } from 'vitest';
import { formatTriggerLevel } from './scopeFormat';

it('signs a trigger level, but not one that reads as zero', () => {
    expect([1.2, -0.5, 0.004, -0.004].map(formatTriggerLevel)).toEqual([
        '+1.20v',
        '-0.50v',
        '0.00v',
        '0.00v',
    ]);
});
