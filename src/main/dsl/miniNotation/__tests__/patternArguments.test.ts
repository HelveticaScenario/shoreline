/** Pattern objects given to pattern methods where mini-notation may go. */

import { describe, expect, test } from 'vitest';

import { patternPayload } from '../../patterns';
import { $, $arrange, MiniParseError, type Pattern } from '../index';

/** Each method taking a pattern, with where its payload carries it. */
const TAKERS: ReadonlyArray<
    [name: string, field: string, take: (arg: Pattern) => Pattern]
> = [
    ['fast', 'factor', (arg) => $('c4').fast(arg)],
    ['slow', 'factor', (arg) => $('c4').slow(arg)],
    ['struct', 'bool_pattern', (arg) => $('c4').struct(arg)],
    ['beat t', 't', (arg) => $('c4').beat(arg, 4)],
    ['beat div', 'div', (arg) => $('c4').beat(0, arg)],
    ['glide', 'length', (arg) => $('c4').glide(arg)],
    ['trans', 'rhs', (arg) => $('c4').trans(arg)],
    ['trans.squeeze', 'rhs', (arg) => $('c4').trans.squeeze(arg)],
    ['shift', 'volts', (arg) => $('c4').shift(arg)],
    ['shift.out', 'volts', (arg) => $('c4').shift.out(arg)],
];

describe.each(TAKERS)('.%s', (_name, field, take) => {
    test('carries the payload of the pattern it is given', () => {
        const argument = $arrange([1, $('1 2').fast(2)], [1, $('3')]);
        const payload = patternPayload(take(argument)) as unknown as Record<
            string,
            unknown
        >;
        expect(payload[field]).toBe(patternPayload(argument));
    });

    test('appends a span for each source of the pattern', () => {
        const spans = (arg: Pattern) => patternPayload(take(arg));
        expect(spans($('1'))).toHaveProperty('argument_spans.length', 2);
        expect(spans($('1').fast('2 4'))).toHaveProperty(
            'argument_spans.length',
            3,
        );
    });

    test('refuses a pattern carrying sequencer settings', () => {
        expect(() => take($('1').ribbon(0, 2))).toThrow(
            /cannot take a pattern with \.ribbon, which sets the sequencer/,
        );
    });

    test('refuses an object that is no pattern', () => {
        expect(() => take({} as Pattern)).toThrow(MiniParseError);
    });
});
