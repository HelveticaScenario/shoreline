import { describe, expect, it } from 'vitest';
import { applyEdits, diffSlotFacets, type SourceEdit } from '../index';
import { tokensRead } from './tokensRead';

/** The live text with the code taken out of it in `~`s where that was. */
function shown(playing: string, live: string): string {
    const ghosts = diffSlotFacets(playing, live, 'slot').map(
        ({ committedText, joint, span }): SourceEdit => ({
            end: span.start,
            start: span.start,
            text: `~${joint?.before ?? ''}${committedText}${joint?.after ?? ''}~`,
        }),
    );
    return applyEdits(live, ghosts).text;
}

describe('the place of a removed part', () => {
    it.each([
        [
            'an argument, after the one before it',
            'a: $adsr(\n  $gate,\n  { attack: 1 },\n)',
            'a: $adsr(\n  $gate,\n)',
            'a: $adsr(\n  $gate~, { attack: 1 }~,\n)',
        ],
        [
            'an argument, after the parentheses before it',
            'a: $f((1 + 2), 3)',
            'a: $f((1 + 2))',
            'a: $f((1 + 2)~, 3~)',
        ],
        ['the only argument', 'a: $f(3)', 'a: $f()', 'a: $f(~3~)'],
        [
            'an item, after the parentheses before it',
            'a: $f([(1 + 2), 3])',
            'a: $f([(1 + 2)])',
            'a: $f([(1 + 2)~, 3~])',
        ],
    ])('%s', (_, playing, live, expected) => {
        expect(shown(playing, live)).toBe(expected);
    });
});

it.each([
    ['.h', 'h'],
    ['.hpf', 'hpf'],
    ['.hpf(700)', 'hpf'],
])('`%s` replaces the step that it is typed in place of', (typed, key) => {
    const live = `a: $saw(1)${typed}.gain(2)`;
    const facets = diffSlotFacets('a: $saw(1).lpf(800).gain(2)', live, 'a');
    expect(facets).toMatchObject([
        { committedText: '.lpf(800)', facetKey: key, kind: 'modified' },
    ]);
    const [{ span }] = facets;
    expect(live.slice(span.start, span.end)).toBe(typed);
});

it('reads each of a few hundred changed statements once', async () => {
    const diffAll = () => {
        for (let i = 0; i < 400; i++) {
            diffSlotFacets(`t${i}: $saw(1)`, `t${i}: $saw(2)`, `track:t${i}`);
        }
    };
    diffAll();
    expect(await tokensRead(diffAll)).toBe(0);
});
