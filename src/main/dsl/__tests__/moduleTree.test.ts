import { expect, test } from 'vitest';
import { ModuleTree, moduleTree } from '../moduleTree';

test('a dotted name is in the tree of its namespace', () => {
    const tree = moduleTree([
        ['b', 1],
        ['mi.chorus', 2],
        ['a', 3],
        ['mi.fx.verb', 4],
    ]);
    expect([...tree.keys()]).toEqual(['b', 'mi', 'a']);
    const mi = tree.get('mi') as ModuleTree<number>;
    expect(mi.get('chorus')).toBe(2);
    expect((mi.get('fx') as ModuleTree<number>).get('verb')).toBe(4);
});

test.each([
    [['a', 'a'], 'The name a is taken twice'],
    [['a', 'a.b'], 'a of a.b is both a module and a namespace'],
    [['a.b', 'a'], 'The name a is taken twice'],
])('the names %j clash', (names, message) => {
    expect(() => moduleTree(names.map((name) => [name, 0]))).toThrow(message);
});
