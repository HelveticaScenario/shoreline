import { expect, test } from 'vitest';
import {
    negatableNumber,
    parseShoreline,
    propertiesOf,
    propertyName,
    signedNumericLiteral,
    type ShorelineNode,
} from '@shoreline/lang';

function expression(text: string): ShorelineNode {
    const [statement] = parseShoreline(`(${text})`, { recover: false }).program
        .body;
    if (statement.type !== 'ExpressionStatement') {
        throw new Error(`Not an expression: ${text}`);
    }
    return statement.expression;
}

test.each([
    ['1.5', 1.5],
    ['-2', -2],
    ['+0x10', 16],
    ['!1', null],
    ['~1', null],
    ['-x', null],
    ["'1'", null],
    ['--x', null],
    ['- -1', null],
])('the number signed in place by %s is %s', (text, value) => {
    expect(signedNumericLiteral(expression(text))).toBe(value);
});

test.each([
    ['1.5', 1.5],
    ['-2', -2],
    ['1e-7', 1e-7],
    ['-0x10', -16],
    ['+1', null],
    ["'1'", null],
    ['-x', null],
])('the number or its negative written as %s is %s', (text, value) => {
    expect(negatableNumber(expression(text))).toBe(value);
});

test('a property has a name only when its key is written out', () => {
    const object = expression(
        "{ a: 1, 'b c': 2, 3: 3, [d]: 4, ...e, f, g() {} }",
    );
    expect(propertiesOf(object).map(propertyName)).toEqual([
        'a',
        'b c',
        '3',
        null,
        null,
        'f',
        'g',
    ]);
});
