/** Which errors the tracks in a group of pictures have while a patch is typed. */
import { describe, expect, test } from 'vitest';
import { DIAGNOSTIC_CODES } from '@shoreline/lang';
import { errorsIn } from './errorsIn';

/** The errors in `source` about what its labels end in. */
const labelErrors = (source: string) =>
    errorsIn(source).filter(
        ([, code]) => code === DIAGNOSTIC_CODES.TRACK_LABEL,
    );

describe('a track in a group of pictures', () => {
    const written = '$v.shape(0.1).blur()';
    const started = Array.from({ length: written.length }, (_, i) =>
        written.slice(0, i + 1),
    );

    test.each([
        ...started,
        'pics[0]',
        'undeclared',
        'on ? $v.osc(1) : $saw(1)',
    ])('has no error for its group: %s', (value) => {
        const before = 'const pics = [$v.osc(1)]\nshapes: $v.group()';
        expect(labelErrors(`${before}\ndot$shapes: ${value}`)).toEqual([]);
    });

    test.each([
        ...Array.from({ length: '$v.group()'.length }, (_, i) =>
            '$v.group()'.slice(0, i + 1),
        ),
        '$v.gro()',
        '$v.group().tr',
        '$v.group().hue(0.2)',
        '$v.group((mix) => mix.bl',
        '$v.group((mix) => mix.bloom()).track({ opacity: 0.5 })',
        'groups[0]',
        'on ? $v.group() : $v.osc(5)',
    ])('has no error while its group is %s', (group) => {
        const members = 'dot$shapes: $v.shape(0.1)\nring$shapes: $v.osc(1)';
        expect(labelErrors(`${members}\nshapes: ${group}`)).toEqual([]);
        expect(labelErrors(`shapes: ${group}\n${members}`)).toEqual([]);
    });

    test('can itself be a group, and end in the number of a picture', () => {
        const source = [
            'dot$inner: $v.shape(0.1)',
            'inner$outer: $v.group((mix) => mix.blur())',
            'outer$1: $v.group()',
            'show: outer.add($v.src(1))',
        ].join('\n');
        expect(errorsIn(source)).toEqual([]);
    });
});

test('a sound that the text cannot tell is left to the checker', () => {
    const source =
        'const kit = [$saw(1)]\nkick$shapes: kit[0]\nshapes: $v.group()';
    expect(errorsIn(source)).toEqual([]);
});
