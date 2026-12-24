import { describe, expect, it } from 'vitest';
import { dirtyHighlights } from '../dirtyHighlights';
import { computeLiveBufferVisuals } from '../liveSlotStatus';

const PLAYING = new Map([
    ['const:n', 'const n = 1'],
    ['track:bass', 'bass: $saw(n)'],
    ['track:lead', "lead: $sine('c4')\n  .lpf(800)"],
    ['track:kick', 'kick: $sine(1)'],
]);

const highlightsOf = (source: string, caretLine?: number) =>
    dirtyHighlights(
        computeLiveBufferVisuals(source, {
            caretLine,
            committedSources: PLAYING,
            isRunningBuffer: true,
        }).dirtyFacets,
        false,
    );

/** `source` as shown, with what is gone from it in `~` where it is shown. */
function shown(source: string, caretLine?: number): string {
    const lines = source.split('\n');
    for (const { afterLine, ghost } of highlightsOf(
        source,
        caretLine,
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
        expect(shown(live, 3)).toBe([N, BASS, '', LEAD, '', KICK].join('\n'));
        expect(shown(live, 5)).toBe([N, BASS, LEAD, '', '', KICK].join('\n'));
        expect(shown(`${N}\n${BASS}\n`, 3)).toBe(
            [N, BASS, '', LEAD, `~${KICK}~`].join('\n'),
        );
    });

    it('do not show while the code there may still be them', () => {
        expect(shown([N, BASS, 'lead: ', KICK].join('\n'))).not.toContain('~');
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
                committedSources: PLAYING,
                isRunningBuffer: true,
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
