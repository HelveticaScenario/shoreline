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
    const editLast = (playing: string, live: string) => {
        const offset = live.lastIndexOf('eq(');
        return withControlPlaying(playing, setFreq('1200', offset), {
            liveAnchor: { offset, source: live },
        });
    };

    it('changes the track it is in', () => {
        const playing = `a: $saw('c')${eq(500)}\nb: $saw('e')${eq(700)}`;
        const next = playing.replace('freq: 700', 'freq: 1200');
        expect(editLast(playing, playing)).toBe(next);
        // A track typed above it since, that does not play.
        expect(editLast(playing, `new: $sine('c')${eq(9)}\n${playing}`)).toBe(
            next,
        );
    });

    it('changes the call it is in a track with two', () => {
        const pair = `pair: $mix([$saw('c')${eq(500)}, $saw('e')${eq(700)}])`;
        expect(editLast(pair, pair)).toBe(
            pair.replace('freq: 700', 'freq: 1200'),
        );
        // Its track lost the first call since, so the second is not the one
        // in that place.
        expect(editLast(pair, pair.replace(eq(500), ''))).toBeNull();
    });

    it('changes nothing when which one moved is not known', () => {
        const playing = `a: $saw('c')${eq(500)}\nb: $saw('e')${eq(700)}`;
        expect(withControlPlaying(playing, setFreq('1200'))).toBeNull();
    });
});
