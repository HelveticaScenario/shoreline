import { describe, expect, it } from 'vitest';
import { entriesIn } from '../entries';

/** Each entry of a text, with the name that it starts with. */
const entriesOf = (source: string) =>
    entriesIn(source).map(({ end, isMethod, name, start }) => [
        isMethod ? 'method' : 'entry',
        source.slice(start, end),
        name && source.slice(name.start, name.end),
    ]);

describe('entriesIn', () => {
    it('finds what a call has in its brackets, and what is in that', () => {
        expect(entriesOf("a: $mix([$saw('c2'), intro])")).toEqual([
            ['entry', "[$saw('c2'), intro]", null],
            ['entry', "$saw('c2')", '$saw'],
            ['entry', "'c2'", null],
            ['entry', 'intro', 'intro'],
        ]);
    });

    it('finds the options of a call by name', () => {
        expect(entriesOf('$saw(1, { fm: 2, sync })')).toEqual([
            ['entry', '1', null],
            ['entry', '{ fm: 2, sync }', null],
            ['entry', 'fm: 2', 'fm'],
            ['entry', 'sync', 'sync'],
        ]);
    });

    it('finds the methods of a chain, but not the name of a module', () => {
        expect(entriesOf('$mi.chorus(x)\n    .lpf(3)\n    .mi.dist()')).toEqual(
            [
                ['entry', 'x', 'x'],
                ['method', '.lpf(3)', 'lpf'],
                ['entry', '3', null],
                ['method', '.mi.dist()', 'mi.dist'],
            ],
        );
    });

    it('reads part of a text, which does not parse', () => {
        expect(entriesOf('.lpf(400)\n    .amp(3), fm: 1 }')).toEqual([
            ['method', '.lpf(400)', 'lpf'],
            ['entry', '400', null],
            ['method', '.amp(3)', 'amp'],
            ['entry', '3', null],
        ]);
    });
});
