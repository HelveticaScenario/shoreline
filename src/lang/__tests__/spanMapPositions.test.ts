import { describe, expect, test } from 'vitest';
import { SpanMapFeature } from 'typescript-7/ast';
import { projectOriginalPosition } from '@shoreline/lang';
import { WORKED_EXAMPLE, lower } from './spanMapChecks';

/** The lowered text after the place a position in `source` leads to. */
function textAt(
    source: string,
    offset: number,
    feature: SpanMapFeature = SpanMapFeature.Completion,
): string {
    const { code, spanMap } = lower(source, 'check');
    const at = projectOriginalPosition(spanMap, offset, feature);
    return at === null
        ? 'nowhere'
        : `${code.slice(at - 3, at)}|${code.slice(at, at + 2)}`;
}

describe('where a position in a patch leads', () => {
    const at = (text: string) => {
        const offset = text.indexOf('|');
        return textAt(text.slice(0, offset) + text.slice(offset + 1), offset);
    };

    test.each([
        ["a track's value", 'bass: $saw(1).am|', '.am|);'],
        ["a track's value before a semicolon", 'bass: $saw(1).am|;', '.am|);'],
        [
            "a track's value before its line ends",
            'bass: $saw(1).am|\na: 1',
            '.am|);',
        ],
        ['a `:=` value', '$sine(a := bas|)', 'bas|))'],
        ['a typed `:=` value', '$sine(a: T := bas|)', 'bas|))'],
        [
            "an arrow function's value",
            'const f = () => $sine(a := 1).am|',
            '.am|; ',
        ],
        ['a branch', 'x ? $sine(a := 1).am| : 2', '.am|; '],
        ['a body without braces', 'if (x) $sine(a := 1).am|', '.am| }'],
        [
            'a chain on several lines',
            'bass: $saw(1)\n  .lpf(2)\n  .am|',
            '.am|);',
        ],
        ["a track's group", 'bass$g|: $saw(1)\ng: $group()', 'd g|; '],
    ])('the end of %s is its end', (_, source, expected) => {
        expect(at(source)).toBe(expected);
    });

    test.each([
        ['a track’s value', 'bass: |$saw(1)', '0, |$s'],
        [
            'a statement with a `:=` name',
            'const f = () => { |$sine(a := 1) }',
            'a; |$s',
        ],
        ['a top-level call with a `:=` name', '|$sine(a := 1)', 'rn |$s'],
        ['a spread value', 'f(...|x)', '...|x)'],
        ['a name inside parentheses', '$sine(|a := 1)', 'e((|a '],
    ])('the start of %s is its start', (_, source, expected) => {
        expect(at(source)).toBe(expected);
    });

    test.each([
        ['bass: $saw(1, {\n    |\nlead: $sine(2)', '\n}));'],
        ['const x = $saw(1, { |\nlead: $sine(2)', '\n});'],
        ['bass: $saw(1,|\nlead: $sine(2)', '\n));'],
        ['bass: $saw(1, |', '\n));'],
        ['bass: $saw(1)\n  . |\nlead: $sine(2)', '\n);'],
        ['bass: $saw(1, { // a\n  |\n// b\nlead: 1', '\n// b\n}));'],
        ['bass: $saw(1, { /* a */ |', '\n}));'],
        ['$saw(1, |\n\nlead: $sine(2)', '\n\n);'],
    ])('a cursor in %j is in what is open', (source, after) => {
        const offset = source.indexOf('|');
        const text = source.slice(0, offset) + source.slice(offset + 1);
        const { code, spanMap } = lower(text, 'check');
        const place = projectOriginalPosition(
            spanMap,
            offset,
            SpanMapFeature.Completion,
        );
        expect(place).not.toBeNull();
        expect(code.slice(place!, place! + after.length)).toBe(after);
        expect(
            code.slice(0, place!).endsWith(text.slice(offset - 8, offset)),
        ).toBe(true);
    });

    test('a track’s name leads to its declaration', () => {
        expect(
            textAt(
                WORKED_EXAMPLE,
                WORKED_EXAMPLE.indexOf('bass$sc'),
                SpanMapFeature.Rename,
            ),
        ).toBe('st |ba');
    });

    test('a track’s group leads to the group’s name', () => {
        expect(
            textAt(
                WORKED_EXAMPLE,
                WORKED_EXAMPLE.indexOf('$sc:') + 1,
                SpanMapFeature.Definition,
            ),
        ).toBe('id |sc');
    });

    test('a `:=` name is declared in one place and takes its value in another', () => {
        const offset = WORKED_EXAMPLE.indexOf('seq :=');
        expect(textAt(WORKED_EXAMPLE, offset, SpanMapFeature.Hover)).toBe(
            'w((|se',
        );
        expect(textAt(WORKED_EXAMPLE, offset, SpanMapFeature.Definition)).toBe(
            'et |se',
        );
    });
});
