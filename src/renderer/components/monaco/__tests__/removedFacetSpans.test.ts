import { diffSlotFacets } from '@shoreline/lang';
import { describe, expect, it } from 'vitest';
import { visibleRemovedSpans } from '../removedFacetSpans';

function shown(committed: string, live: string): Record<string, string> {
    const facets = diffSlotFacets(committed, live, 'track:hat', 0);
    return Object.fromEntries(
        [...visibleRemovedSpans(live, facets)].map(([facet, span]) => [
            facet.label,
            live.slice(span.start, span.end),
        ]),
    );
}

const COMMITTED = `hat: $saw('c2')
  .hpf(300)
  .comp({
    threshold: 1,
  })
  .amp(3)`;

describe('visibleRemovedSpans', () => {
    it('stops at the end of a commented-out step', () => {
        const live = COMMITTED.replace('.hpf(300)', '// .hpf(300)');
        expect(shown(COMMITTED, live)).toEqual({ hpf: '// .hpf(300)' });
    });

    it('gives neighbouring commented-out steps their own lines', () => {
        const live = `hat: $saw('c2')
  // .hpf(300)
  // .comp({
  //   threshold: 1,
  // })
  .amp(3)`;
        expect(shown(COMMITTED, live)).toEqual({
            comp: '// .comp({\n  //   threshold: 1,\n  // })',
            hpf: '// .hpf(300)',
        });
    });

    it('finds steps that one comment holds, however it is laid out', () => {
        expect(
            shown(
                "hat: $saw('c2').hpf(300).lpf(80 + 9).amp(3)",
                "hat: $saw('c2') //.hpf( 300 ).lpf(80\n  // + 9)\n.amp(3)",
            ),
        ).toEqual({ hpf: '//.hpf( 300 )', lpf: '.lpf(80\n  // + 9)' });
    });

    it.each([
        '',
        ' // root',
        '\n  // the low end\n',
        '\n  // .hpf is too dark here',
        '\n  // no .hpf',
        '\n  // .hpf(400)?',
    ])(
        'is empty where a step was deleted, beside the comment "%s"',
        (comment) => {
            const live = COMMITTED.replace('\n  .hpf(300)', comment);
            expect(shown(COMMITTED, live)).toEqual({ hpf: '' });
        },
    );
});
