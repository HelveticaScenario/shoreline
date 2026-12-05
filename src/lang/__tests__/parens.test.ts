import { describe, expect, test } from 'vitest';
import { outerRange, walkAst, type ShorelineNode } from '@shoreline/lang';
import { strictParse } from './strictParse';

/** `outer text -> node text` of every node in parentheses, in source order. */
function parenthesised(source: string): string[] {
    const found: ShorelineNode[] = [];
    walkAst(strictParse(source), (node) => {
        if (node.extra?.parenStart !== undefined) {
            found.push(node);
        }
    });
    return found
        .sort((a, b) => outerRange(a).start - outerRange(b).start)
        .map((node) => {
            const { end, start } = outerRange(node);
            return `${source.slice(start, end)} -> ${source.slice(node.start, node.end)}`;
        });
}

describe('outerRange', () => {
    test.each<[string, string[]]>([
        ['f(a)', []],
        ['((a))', ['((a)) -> a']],
        ['( /* x */ ( a ) // y\n )', ['( /* x */ ( a ) // y\n ) -> a']],
        ['(a)[(b)]', ['(a) -> a', '(b) -> b']],
        ['((a), b)', ['((a), b) -> (a), b', '(a) -> a']],
        ['(a + b) * c', ['(a + b) -> a + b']],
        ['a ? (b) : (c => d)', ['(b) -> b', '(c => d) -> c => d']],
        ['(a?.b).c', ['(a?.b) -> a?.b']],
        ['(a) = b', ['(a) -> a']],
        ['() => ({ a })', ['({ a }) -> { a }']],
        ['(() => a)()', ['(() => a) -> () => a']],
        ['(a) => a', []],
        ['(a = (b)) => a', ['(b) -> b']],
        ['(a: number): number => (a)', ['(a) -> a']],
        ['<T>(a: T) => (a)', ['(a) -> a']],
        ['async (a) => (a)', ['(a) -> a']],
        ['(async (a) => a)', ['(async (a) => a) -> async (a) => a']],
        ['async(a)', []],
        ['new (a.b())()', ['(a.b()) -> a.b()']],
        ['(new a)()', ['(new a) -> new a']],
        ['if (a) b', []],
        ['while ((a)) (b)', ['(a) -> a', '(b) -> b']],
        ['(a as b).c', ['(a as b) -> a as b']],
        ['<b>(a)', ['(a) -> a']],
        ['(a)!', ['(a) -> a']],
        ['(f<T>)', ['(f<T>) -> f<T>']],
        ['let a: (b)', []],
        ['(a: b := c)', ['(a: b := c) -> a: b := c']],
        ['a := (b)', ['(b) -> b']],
        ['x ? (a := b) : c', ['(a := b) -> a := b']],
        ['f((a := b, c))', ['(a := b, c) -> a := b, c']],
        ['kick: ((a))', ['((a)) -> a']],
    ])('%s', (source, expected) => {
        expect(parenthesised(source)).toEqual(expected);
    });

    test('a node without parentheses is its own range', () => {
        const [statement] = strictParse('f(a)').body;
        expect(outerRange(statement)).toEqual({ end: 4, start: 0 });
    });

    test('a spread parameter list keeps no range', () => {
        // Acorn marks a type parameter's trailing comma in `extra` as well.
        expect(parenthesised('<T,>(...a: T[]) => a')).toEqual([]);
    });
});
