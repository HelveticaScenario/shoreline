import type { ModuleSchema } from '@modular/core';
import schemas from '@modular/core/schemas.json';
import { describe, expect, it } from 'vitest';
import {
    createFacetParamResolver,
    optionsAround,
    orderedEntries,
    parseShoreline,
} from '../index';

const paramsOf = createFacetParamResolver(schemas as unknown as ModuleSchema[]);
const CODE = `let n = 1
const up = () => ++n
const twice = (x) => x * 2
const cfg = { a: 1 }
`;

/** The entries of the options in a track that have to run in order. */
function orderedIn(options: string): string[] {
    const source = `${CODE}x: $saw('c2', { ${options} })`;
    const { program } = parseShoreline(source);
    const [found] = optionsAround(program, source.lastIndexOf('{'), paramsOf);
    return orderedEntries(program, found);
}

describe('the options that have to run in the order they are in', () => {
    it.each([
        ['fm: 1, pw: 2', 'plain values'],
        ["fm: $sine('1hz').range(0, 5), pw: $noise()", 'modules'],
        ['fm: cfg.a, pw: n, shape: twice(n)', 'what is only read'],
        ['fm: up(), pw: 2', 'one that changes something nothing else reads'],
    ])('are not in { %s }: %s', (options) => {
        expect(orderedIn(options).length).toBeLessThan(2);
    });

    it.each([
        ["fm: lfo := $sine('1hz'), pw: lfo", ['fm', 'pw']],
        ['fm: up(), pw: n', ['fm', 'pw']],
        ['pw: n, shape: 2, fm: up()', ['pw', 'fm']],
        ['fm: up(), pw: up()', ['fm', 'pw']],
        ['fm: up(), pw: cfg.a, shape: 2', ['fm', 'pw']],
    ])(
        'are those of { %s } that change or read something',
        (options, names) => {
            expect(orderedIn(options)).toEqual(names);
        },
    );
});
