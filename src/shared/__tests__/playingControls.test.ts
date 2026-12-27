import { describe, expect, it } from 'vitest';
import {
    controlApplyEventToIntent,
    withControlPlaying,
} from '../playingControls';
import type {
    SemanticControlIntent,
    SessionControlApplyEvent,
} from '../sessionTypes';

const PLAYING = `// the filter
const g = $cGroup('Filter')
reverb: $bus($reverb($in))
bass: $saw('c2').lpf($slider('cut', 100, 0, 1000, g)).eq({ sections: [{ type: 'bell', freq: 500, gain: 0, q: 1 }] })
(() => $setTempo(120))()
lead: $sine('e4').gain($toggleBtn('on', false)) // loud
const env = $keyframes([0, [1, 0.5], 0])
$setMainGain(5)
`;

type MixerIntent = Extract<SemanticControlIntent, { kind: 'mixer' }>;
const mixer = (
    trackKey: string,
    action: MixerIntent['action'],
): MixerIntent => ({
    action,
    bufferPath: 'main.sl',
    kind: 'mixer',
    trackKey,
});

const MUTE = mixer('bass', { prop: 'mute', type: 'state', value: true });

const setFreq = (text: string, anchorOffset = 0) => ({
    anchorOffset,
    bufferPath: 'main.sl',
    kind: 'eq' as const,
    ops: [
        {
            field: 'freq' as const,
            index: 0,
            kind: 'set' as const,
            value: { text },
        },
    ],
    target: { count: 1, list: null, listCount: 0 },
});

const eq = (freq: number) =>
    `.eq({ sections: [{ type: 'bell', freq: ${freq}, gain: 0, q: 1 }] })`;

describe('a control that moves', () => {
    it.each<[string, SemanticControlIntent, string, string]>([
        ['a mute', MUTE, 'bass: ', '_bass: '],
        [
            'a send to a bus',
            mixer('lead', { target: 'reverb', type: 'send', value: 2.5 }),
            "$toggleBtn('on', false))",
            "$toggleBtn('on', false)).track({ sends: [reverb, 2.5] })",
        ],
        ['an EQ', setFreq('1200'), 'freq: 500', 'freq: 1200'],
        [
            'an envelope',
            {
                anchorOffset: 0,
                bufferPath: 'main.sl',
                expectedCount: 3,
                kind: 'keyframes',
                ops: [
                    {
                        field: 'value',
                        index: 1,
                        kind: 'setLiteral',
                        text: '2.5',
                    },
                ],
            },
            '[1, 0.5]',
            '[2.5, 0.5]',
        ],
    ])('changes only its own value: %s', (_what, intent, was, is) => {
        expect(withControlPlaying(PLAYING, intent)).toBe(
            PLAYING.replace(was, is),
        );
    });

    it.each<[string, SessionControlApplyEvent, string, string]>([
        [
            'a slider',
            {
                bufferPath: 'main.sl',
                group: ['Filter'],
                kind: 'slider',
                label: 'cut',
                live: false,
                value: 650,
            },
            "'cut', 100",
            "'cut', 650",
        ],
        [
            'a toggle',
            {
                bufferPath: 'main.sl',
                group: ['lead'],
                kind: 'button',
                label: 'on',
                mode: 'toggle',
                pressed: true,
            },
            "'on', false",
            "'on', true",
        ],
        [
            'the main gain',
            {
                action: { type: 'gain', value: 4.5 },
                bufferPath: 'main.sl',
                kind: 'mixer',
                live: false,
                main: true,
                trackKey: 'main',
            },
            '$setMainGain(5)',
            '$setMainGain(4.5)',
        ],
    ])(
        "changes only its own value when it is another performer's: %s",
        (_what, event, was, is) => {
            const intent = controlApplyEventToIntent(event);
            expect(intent && withControlPlaying(PLAYING, intent)).toBe(
                PLAYING.replace(was, is),
            );
        },
    );

    it('changes nothing when it only edits code', () => {
        expect(
            withControlPlaying(PLAYING, { ...MUTE, codeOnly: true }),
        ).toBeNull();
        expect(
            withControlPlaying(PLAYING, {
                bufferPath: 'main.sl',
                codeOnly: true,
                group: ['Filter'],
                kind: 'slider',
                label: 'cut',
                value: 800,
            }),
        ).toBeNull();
    });

    it('changes nothing when what plays has no such control', () => {
        expect(
            withControlPlaying(
                PLAYING,
                mixer('pad', { type: 'gain', value: 4 }),
            ),
        ).toBeNull();
        expect(withControlPlaying('', setFreq('1200'))).toBeNull();
    });

    it('adds the main gain as a setting of its own', () => {
        const playing = "lead: $sine('c4')\n";
        const next = withControlPlaying(playing, {
            action: { type: 'gain', value: 4 },
            bufferPath: 'main.sl',
            kind: 'mixer',
            main: true,
            trackKey: '__main__',
        });
        expect(next).toContain(playing);
        expect(next).toContain('$setMainGain(4)');
    });
});

describe('an EQ that moves, of several', () => {
    /** What plays once EQ `nth` of `live` moves, `live` having it or not yet. */
    const moved = (playing: string, live: string, nth: number) => {
        const offset = [...live.matchAll(/eq\(/g)][nth].index;
        const at = live.indexOf('freq: ', offset);
        const written =
            live.slice(0, at) + live.slice(at).replace(/\d+/, '1200');
        const [before, after] = [live, written].map((source) =>
            withControlPlaying(playing, setFreq('1200', offset), {
                liveAnchor: { offset, source },
            }),
        );
        return { after, before };
    };
    const both = (next: string | null) => ({ after: next, before: next });
    const to1200 = (playing: string, freq: number) =>
        playing.replace(`freq: ${freq}`, 'freq: 1200');

    it('changes the track it is in', () => {
        const playing = `a: $saw('c')${eq(500)}\nb: $saw('e')${eq(700)}`;
        expect(moved(playing, playing, 1)).toEqual(both(to1200(playing, 700)));
        // A track typed above it since, that does not play.
        const live = `new: $sine('c')${eq(9)}\n${playing}`;
        expect(moved(playing, live, 2)).toEqual(both(to1200(playing, 700)));
        expect(moved(playing, live, 0)).toEqual(both(null));
    });

    it.each([
        ['side by side', `m: $mix([$saw('c')${eq(500)}, $saw('e')${eq(700)}])`],
        ['in a chain', `m: $saw('c')${eq(500)}${eq(700)}`],
        [
            'one inside the other',
            `m: $saw('c')${eq(500)}.fm($sine(1)${eq(700)})`,
        ],
    ])('changes the call it is in: %s', (_which, playing) => {
        expect(moved(playing, playing, 0)).toEqual(both(to1200(playing, 500)));
        expect(moved(playing, playing, 1)).toEqual(both(to1200(playing, 700)));
        // The other one has edits that do not play.
        const live = playing.replace('gain: 0', 'gain: 6');
        expect(moved(playing, live, 1)).toEqual(both(to1200(playing, 700)));
    });

    it('never changes another where calls have come, gone or moved', () => {
        const call = (note: string, freq: number) =>
            `$eq($saw('${note}'), { sections: [{ type: 'bell', freq: ${freq}, gain: 0, q: 1 }] })`;
        const [a, b, c] = [call('c', 500), call('e', 700), call('g', 900)];
        const mix = (...calls: string[]) => `m: $mix([${calls.join(', ')}])`;
        const playing = mix(a, b);
        for (const live of [
            mix(b),
            mix(b, a),
            mix(c, a, b),
            mix(a, c, b),
            mix(b, c),
        ]) {
            const nth = [...live.matchAll(/freq: (\d+)/g)].findIndex(
                ([, freq]) => freq === '700',
            );
            const { after, before } = moved(playing, live, nth);
            for (const next of [after, before]) {
                expect([null, to1200(playing, 700)], live).toContain(next);
            }
        }
    });

    it('never changes another after two edits, by the text before it moved', () => {
        const [A, B, C] = [
            `$saw('c')${eq(500)}`,
            `$sine('e')${eq(700)}`,
            `$pulse('g')${eq(900)}`,
        ];
        const mix = (...items: string[]) => `m: $mix([${items.join(', ')}])`;
        const played = mix(A, B, C);
        const twice = `m: $saw('c')${eq(500)}${eq(800)}`;
        const swapped = `m: $saw('c')${eq(800)}${eq(500).replace('gain: 0', 'gain: 3')}`;
        for (const [playing, live, freq] of [
            [played, mix(C, B), 900],
            [played, mix(B, B, C), 700],
            [twice, swapped, 800],
        ] as const) {
            const { before } = moved(playing, live, 0);
            expect([null, to1200(playing, freq)], live).toContain(before);
        }
    });

    it('changes nothing where copies of it could be the one', () => {
        const one = `$out($saw('c')${eq(500)})`;
        expect(moved(one, `${one}\n${one}`, 1)).toEqual(both(null));
    });

    it('changes nothing when which one moved is not known', () => {
        const playing = `a: $saw('c')${eq(500)}\nb: $saw('e')${eq(700)}`;
        expect(withControlPlaying(playing, setFreq('1200'))).toBeNull();
    });
});

describe('an envelope that moves, in one of several like statements', () => {
    const PLAYED =
        '$out($sine($keyframes([0, 1])))\n$out($saw($keyframes([2, 3])))';
    const setFirst = (live: string, was: string) => {
        const offset = live.indexOf(`$keyframes([${was}`);
        return withControlPlaying(
            PLAYED,
            {
                anchorOffset: offset,
                bufferPath: 'main.sl',
                expectedCount: 2,
                kind: 'keyframes',
                ops: [
                    { field: 'value', index: 0, kind: 'setLiteral', text: '9' },
                ],
            },
            { liveAnchor: { offset, source: live } },
        );
    };
    const ABOVE = '$out($tri($keyframes([7, 8])))';

    it('changes its own statement, below one that does not play', () => {
        const live = `${ABOVE}\n${PLAYED}`;
        expect(setFirst(live, '0')).toBe(PLAYED.replace('[0', '[9'));
        expect(setFirst(live, '2')).toBe(PLAYED.replace('[2', '[9'));
        expect(setFirst(live, '7')).toBeNull();
    });

    it('changes its own statement beside one that is gone', () => {
        const [first, second] = PLAYED.split('\n');
        expect(setFirst(first, '0')).toBe(PLAYED.replace('[0', '[9'));
        expect(setFirst(second, '2')).toBe(PLAYED.replace('[2', '[9'));
    });
});
