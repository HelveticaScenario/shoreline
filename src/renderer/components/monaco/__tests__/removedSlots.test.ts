import { describe, expect, it } from 'vitest';
import { dirtyHighlights } from '../dirtyHighlights';
import { computeLiveBufferVisuals } from '../liveSlotStatus';

const PLAYING = `const n = 1
bass: $saw(n)
lead: $sine('c4')
  .lpf(800)
kick: $sine(1)
`;

type Shown = Parameters<typeof computeLiveBufferVisuals>[1];

const highlightsOf = (source: string, options: Partial<Shown> = {}) =>
    dirtyHighlights(
        computeLiveBufferVisuals(source, { playing: PLAYING, ...options })
            .dirtyFacets,
        false,
    );

/** `source` as shown, with what is gone from it in `~` where it is shown. */
function shown(source: string, options?: Partial<Shown>): string {
    const lines = source.split('\n');
    for (const { afterLine, ghost } of highlightsOf(
        source,
        options,
    ).toReversed()) {
        if (afterLine !== null) {
            lines.splice(afterLine, 0, `~${ghost}~`);
        }
    }
    return lines.join('\n');
}

describe('statements that play and are gone from the text', () => {
    const N = 'const n = 1';
    const BASS = 'bass: $saw(n)';
    const LEAD = "~lead: $sine('c4').lpf(800)~";
    const KICK = 'kick: $sine(1)';

    it.each([
        ['between', [N, BASS, KICK], [N, BASS, LEAD, KICK]],
        ['after a gap', [N, BASS, '', KICK], [N, BASS, LEAD, '', KICK]],
        [
            'after what took its place',
            [N, BASS, 'pad: $saw(2)', KICK],
            [N, BASS, 'pad: $saw(2)', LEAD, KICK],
        ],
        [
            'at the top',
            [BASS, "lead: $sine('c4')\n  .lpf(800)", KICK],
            [`~${N}~`, BASS, "lead: $sine('c4')\n  .lpf(800)", KICK],
        ],
        ['at the end, in order', [N, BASS], [N, BASS, LEAD, `~${KICK}~`]],
        ['of all', [''], ['', `~${N}~`, `~${BASS}~`, LEAD, `~${KICK}~`]],
    ])('show where they were: %s', (_, live, expected) => {
        expect(shown(live.join('\n'))).toBe(expected.join('\n'));
    });

    it('show below the caret, which stays where it is', () => {
        const live = [N, BASS, '', '', KICK].join('\n');
        expect(shown(live, { caretLine: 3 })).toBe(
            [N, BASS, '', LEAD, '', KICK].join('\n'),
        );
        expect(shown(live, { caretLine: 5 })).toBe(
            [N, BASS, LEAD, '', '', KICK].join('\n'),
        );
        expect(shown(`${N}\n${BASS}\n`, { caretLine: 3 })).toBe(
            [N, BASS, '', LEAD, `~${KICK}~`].join('\n'),
        );
    });

    it('do not show while the code there may still be them', () => {
        expect(shown([N, BASS, 'lead: ', KICK].join('\n'))).not.toContain('~');
    });

    it('stay where they are shown between the statements around them', () => {
        const at = (afterLine: number, ...live: string[]) =>
            shown(live.join('\n'), {
                caretLine: 3,
                shownAt: new Map([['track:lead', afterLine]]),
            });
        const PAD = 'pad: $saw(2)';
        expect(at(2, N, BASS, '', KICK)).toBe(
            [N, BASS, LEAD, '', KICK].join('\n'),
        );
        expect(at(2, N, BASS, PAD, KICK)).toBe(
            [N, BASS, LEAD, PAD, KICK].join('\n'),
        );
        expect(at(2, N, BASS, 'pad: $saw(', KICK)).toBe(
            [N, BASS, LEAD, 'pad: $saw(', KICK].join('\n'),
        );
        const split = 'pad: $saw(2)\n  .lpf(800)';
        expect(at(3, N, BASS, split, KICK)).toBe(
            [N, BASS, split, LEAD, KICK].join('\n'),
        );
        expect(at(1, N, BASS, KICK)).toBe([N, BASS, LEAD, KICK].join('\n'));
        expect(at(3, N, BASS, KICK)).toBe([N, BASS, LEAD, KICK].join('\n'));
    });

    it('mark the comment that holds them', () => {
        const live = [
            N,
            BASS,
            "// lead: $sine('c4')",
            '//   .lpf(800)',
            KICK,
        ].join('\n');
        expect(shown(live)).toBe(live);
        expect(highlightsOf(live)).toMatchObject([
            {
                ghost: null,
                isRemoved: false,
                range: { endLineNumber: 4, startColumn: 1, startLineNumber: 3 },
            },
        ]);
    });

    it('are told from others of their kind that stay', () => {
        const [one, two, three] = [1, 2, 3].map((n) => `console.log(${n})`);
        const facets = (playing: string[], live: string[]) =>
            computeLiveBufferVisuals(live.join('\n'), {
                playing: playing.join('\n'),
            }).dirtyFacets.map(({ facetId, kind, playing: was }) => [
                facetId,
                kind,
                was,
            ]);
        expect(facets([one, two], [two])).toEqual([
            ['call:console.log::delete', 'removed', one],
        ]);
        expect(facets([one, two], [three, one, two])).toEqual([
            ['call:console.log', 'added', null],
        ]);
    });

    it('belong to whoever took them out', () => {
        const { dirtyFacets } = computeLiveBufferVisuals(
            [N, BASS, KICK].join('\n'),
            {
                claims: {
                    'track:lead::delete': {
                        peerId: 'ana',
                        slotId: 'track:lead::delete',
                    },
                },
                playing: PLAYING,
                peers: [
                    { color: '#fff', id: 'ana', name: 'Ana', role: 'guest' },
                ],
                selfId: 'fred',
            },
        );
        expect(dirtyFacets.map(({ message }) => message)).toEqual([
            'Removed lead · Ana',
        ]);
        expect(dirtyHighlights(dirtyFacets, true)[0].group).toBe('other');
    });
});
