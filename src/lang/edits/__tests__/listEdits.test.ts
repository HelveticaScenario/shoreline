import { describe, expect, test } from 'vitest';

import {
    applyEdit,
    appendArgument,
    appendArrayElement,
    appendObjectArgument,
    appendObjectProperty,
    isIdentifier,
    isNode,
    parseShoreline,
    walkAst,
    type ListEdit,
    type ParseResult,
    type ShorelineNode,
} from '@shoreline/lang';
import { CODE_STYLE } from './codeStyle';

const LAYOUT = { ...CODE_STYLE, tabWidth: 2 };

function parse(source: string): ParseResult {
    return parseShoreline(source, { recover: true });
}

function first(parsed: ParseResult, type: string): ShorelineNode {
    let found: ShorelineNode | undefined;
    walkAst(parsed.program, (node) => {
        if (!found && node.type === type) {
            found = node;
            return false;
        }
    });
    return found!;
}

/** The source after `edit`, verifying `elementOffset` points at `element`. */
function applied(source: string, edit: ListEdit | null, element: string) {
    expect(edit).not.toBeNull();
    const out = applyEdit(source, edit!);
    const at = edit!.start + edit!.elementOffset;
    expect(out.slice(at, at + element.length)).toBe(element);
    return out;
}

describe('appendObjectProperty', () => {
    const add = (source: string, prop = 'b: 2') => {
        const parsed = parse(source);
        const obj = first(parsed, 'ObjectExpression');
        return applied(
            source,
            appendObjectProperty(parsed, obj, prop, LAYOUT),
            prop,
        );
    };

    test('appends inline to a clean object', () => {
        expect(add(`f({ a: 1 })`)).toBe(`f({ a: 1, b: 2 })`);
        expect(add(`f({})`)).toBe(`f({ b: 2 })`);
    });

    test('repairs stray and missing commas', () => {
        expect(add(`f({ a: 1,, })`)).toBe(`f({ a: 1, b: 2 })`);
        expect(add(`f({ , a: 1 })`)).toBe(`f({  a: 1, b: 2 })`);
        expect(add(`f({ a: 1 c: 3 })`)).toBe(`f({ a: 1, c: 3, b: 2 })`);
        expect(add(`f({,})`)).toBe(`f({ b: 2 })`);
    });

    test('keeps comments while repairing', () => {
        expect(add(`f({ a: 1 /* x, y */,, })`)).toBe(
            `f({ a: 1 /* x, y */, b: 2 })`,
        );
    });

    test('an expanded object gets the property on its own line', () => {
        expect(add(`f({\n  a: 1,,\n})`)).toBe(`f({\n  a: 1,\n  b: 2,\n})`);
    });
});

describe('appendArgument', () => {
    const add = (source: string, text = 'x') => {
        const parsed = parse(source);
        const call = first(parsed, 'CallExpression');
        return applied(source, appendArgument(parsed, call, text), text);
    };

    test('appends to the call named, not an outer call of its chain', () => {
        const source = `a.f(1,,).g()`;
        const parsed = parse(source);
        let inner: ShorelineNode | undefined;
        walkAst(parsed.program, (node) => {
            if (
                node.type === 'CallExpression' &&
                isNode(node.callee) &&
                node.callee.type === 'MemberExpression' &&
                isIdentifier(node.callee.property) &&
                node.callee.property.name === 'f'
            ) {
                inner = node;
            }
        });
        expect(applied(source, appendArgument(parsed, inner!, 'x'), 'x')).toBe(
            `a.f(1, x).g()`,
        );
    });

    test('a trailing comma becomes the separator', () => {
        expect(add(`f(1,)`)).toBe(`f(1, x)`);
        expect(add(`f(,)`)).toBe(`f(x)`);
    });

    test('an expanded argument list gets the argument on its own line', () => {
        expect(add(`f(\n  1,\n)`)).toBe(`f(\n  1,\n  x,\n)`);
    });
});

describe('appendObjectArgument', () => {
    test('hugs the object when it does not fit', () => {
        const source = `f(1)`;
        const parsed = parse(source);
        const prop = 'a'.repeat(80);
        const out = applied(
            source,
            appendObjectArgument(
                parsed,
                first(parsed, 'CallExpression'),
                prop,
                LAYOUT,
            ),
            prop,
        );
        expect(out).toBe(`f(1, {\n  ${prop},\n})`);
    });

    test('measures and indents by the object line in an expanded call', () => {
        const add = (source: string, prop: string) => {
            const parsed = parse(source);
            return applied(
                source,
                appendObjectArgument(
                    parsed,
                    first(parsed, 'CallExpression'),
                    prop,
                    LAYOUT,
                ),
                prop,
            );
        };
        const long = 'a'.repeat(80);
        expect(add(`f(\n  ${'b'.repeat(70)},\n)`, 'c: 1')).toBe(
            `f(\n  ${'b'.repeat(70)},\n  { c: 1 },\n)`,
        );
        expect(add(`f(\n  b,\n)`, long)).toBe(
            `f(\n  b,\n  {\n    ${long},\n  },\n)`,
        );
    });
});

describe('appendArrayElement', () => {
    const add = (source: string) => {
        const parsed = parse(source);
        return applied(
            source,
            appendArrayElement(parsed, first(parsed, 'ArrayExpression'), 'x'),
            'x',
        );
    };

    test('keeps array holes, which are elements', () => {
        expect(add(`[1, , 2]`)).toBe(`[1, , 2, x]`);
    });

    test('repairs a missing comma', () => {
        expect(add(`[1 2]`)).toBe(`[1, 2, x]`);
    });
});

describe('a literal without its closing bracket', () => {
    test('takes no appended property or element', () => {
        const objFile = parse('f({ a: 1\nconst x = 2');
        const obj = first(objFile, 'ObjectExpression');
        expect(appendObjectProperty(objFile, obj, 'b: 2', LAYOUT)).toBeNull();
        const arrFile = parse('f([1, 2\nconst x = 2');
        const arr = first(arrFile, 'ArrayExpression');
        expect(appendArrayElement(arrFile, arr, '3')).toBeNull();
    });

    test('is told apart from a nested literal that is closed', () => {
        const objFile = parse('f({ a: { b: 1 }');
        const obj = first(objFile, 'ObjectExpression');
        expect(appendObjectProperty(objFile, obj, 'z: 9', LAYOUT)).toBeNull();
        const arrFile = parse('f([[1, 2]');
        const arr = first(arrFile, 'ArrayExpression');
        expect(appendArrayElement(arrFile, arr, '9')).toBeNull();
        const indexFile = parse('f([1, x[0]');
        const indexed = first(indexFile, 'ArrayExpression');
        expect(appendArrayElement(indexFile, indexed, '9')).toBeNull();
    });
});

describe('a list beside parentheses', () => {
    test('appends after the parentheses of its last element', () => {
        const object = parse('f({ a: (1) })');
        expect(
            applied(
                object.source,
                appendObjectProperty(
                    object,
                    first(object, 'ObjectExpression'),
                    'b: 2',
                    LAYOUT,
                ),
                'b: 2',
            ),
        ).toBe('f({ a: (1), b: 2 })');
        const array = parse('[0, (1)]');
        expect(
            applied(
                array.source,
                appendArrayElement(array, first(array, 'ArrayExpression'), 'x'),
                'x',
            ),
        ).toBe('[0, (1), x]');
        for (const [source, expected] of [
            ['f((1))', 'f((1), x)'],
            ['(f)((1))', '(f)((1), x)'],
            ['(f /* ( */)()', '(f /* ( */)(x)'],
            ['f<(a: A) => B>()', 'f<(a: A) => B>(x)'],
            ['f?.(1)', 'f?.(1, x)'],
        ]) {
            const call = parse(source);
            expect(
                applied(
                    source,
                    appendArgument(call, first(call, 'CallExpression'), 'x'),
                    'x',
                ),
            ).toBe(expected);
        }
    });
});

describe('a list in broken code', () => {
    const add = (source: string) => {
        const parsed = parse(source);
        const obj = first(parsed, 'ObjectExpression');
        const edit = appendObjectProperty(parsed, obj, 'b: 2', LAYOUT);
        return edit && applied(source, edit, 'b: 2');
    };

    test('keeps the types in it', () => {
        expect(add('f({ a: x as any }')).toBe('f({ a: x as any, b: 2 }');
        expect(add('f({ a: x! }')).toBe('f({ a: x!, b: 2 }');
    });

    test('takes no edit when its separators cannot be told from its types', () => {
        expect(add('f({ a: x as any c: 1 })')).toBeNull();
        expect(add('f({ a: x satisfies any,, })')).toBeNull();
        expect(add('f({ a: x! c: 1 })')).toBeNull();
        expect(add('f({ a: (x: number): number => x c: 1 })')).toBeNull();
        expect(add('f({ a: g(1 +), c: 1 })')).toBeNull();
    });
});
