import { describe, expect, test } from 'vitest';

import { mixerOn, track } from './mixerHarness';

const SOURCE = "lead: $sine('c4')\nbass: $saw('c2')\n";
const tracks = () => [track('lead'), track('bass')];

describe('a plain click', () => {
    test('mute closes the gate, prefixes the label and shows muted', () => {
        const { mixer, calls, text } = mixerOn(SOURCE, tracks());
        mixer.tracks.toggle('lead', 'mute', false);
        expect(calls).toEqual([
            [
                'mute-lead',
                '$signal',
                [{ op: 'set', path: ['value'], value: 0 }],
            ],
        ]);
        expect(text()).toBe("_lead: $sine('c4')\nbass: $saw('c2')\n");
        expect(mixer.store.output('lead')?.mute).toBe(true);
        expect(mixer.store.ghost('lead')).toBeUndefined();
    });

    test('unmute opens the gate again', () => {
        const { mixer, calls, text } = mixerOn(SOURCE, tracks());
        mixer.tracks.toggle('lead', 'mute', false);
        mixer.tracks.toggle('lead', 'mute', false);
        expect(calls.at(-1)).toEqual([
            'mute-lead',
            '$signal',
            [{ op: 'set', path: ['value'], value: 5 }],
        ]);
        expect(text()).toBe(SOURCE);
    });

    test('solo closes only the gates of the other tracks', () => {
        const { mixer, calls, text } = mixerOn(SOURCE, tracks());
        mixer.tracks.toggle('bass', 'solo', false);
        expect(calls).toEqual([
            [
                'mute-lead',
                '$signal',
                [{ op: 'set', path: ['value'], value: 0 }],
            ],
        ]);
        expect(text()).toBe("lead: $sine('c4')\nS_bass: $saw('c2')\n");
        expect(mixer.store.output('bass')?.solo).toBe(true);
    });

    test('a bus has no solo', () => {
        const { mixer, calls, text } = mixerOn(SOURCE, [
            track('lead'),
            track('bass', { isBus: true }),
        ]);
        mixer.tracks.toggle('bass', 'solo', false);
        expect(calls).toEqual([]);
        expect(text()).toBe(SOURCE);
    });

    test('reaches the audio alone while the editor shows another buffer', () => {
        const { mixer, calls, text } = mixerOn(SOURCE, tracks());
        mixer.edits.setVisibleBuffer('another-buffer');
        mixer.tracks.toggle('lead', 'mute', false);
        expect(calls).toHaveLength(1);
        expect(text()).toBe(SOURCE);
        expect(mixer.store.output('lead')?.mute).toBe(true);
    });
});

describe('a code-only click', () => {
    test('edits the source and ghosts, leaving the audio', () => {
        const { mixer, calls, text } = mixerOn(SOURCE, tracks());
        mixer.tracks.toggle('lead', 'mute', true);
        expect(calls).toEqual([]);
        expect(text()).toBe("_lead: $sine('c4')\nbass: $saw('c2')\n");
        expect(mixer.store.output('lead')?.mute).toBe(false);
        expect(mixer.store.ghost('lead')).toEqual({ mute: true });
    });

    test('a second one brings the code back to the audio', () => {
        const { mixer, text } = mixerOn(SOURCE, tracks());
        mixer.tracks.toggle('lead', 'mute', true);
        mixer.tracks.toggle('lead', 'mute', true);
        expect(text()).toBe(SOURCE);
        expect(mixer.store.ghost('lead')).toBeUndefined();
    });

    test('leaves no ghost when the source cannot be edited', () => {
        const { mixer } = mixerOn(SOURCE, tracks());
        mixer.edits.setVisibleBuffer('another-buffer');
        mixer.tracks.toggle('lead', 'mute', true);
        expect(mixer.store.ghost('lead')).toBeUndefined();
    });

    test('a plain click keeps the other control as the code has it', () => {
        const { mixer, text } = mixerOn(SOURCE, tracks());
        mixer.tracks.toggle('bass', 'solo', true);
        mixer.tracks.toggle('bass', 'mute', false);
        expect(text()).toBe("lead: $sine('c4')\nS__bass: $saw('c2')\n");
        expect(mixer.store.ghost('bass')).toEqual({ solo: true });
    });
});

describe('a patch run that applies', () => {
    test('keeps the mute and solo of tracks clicked after it started', () => {
        const { mixer } = mixerOn(SOURCE, tracks());
        const clickMark = mixer.store.trackClickMark;
        mixer.tracks.toggle('bass', 'solo', false);
        // The run compiled the source from before the click.
        mixer.commit(tracks(), null, null, clickMark);
        expect(mixer.store.output('bass')).toMatchObject({
            mute: false,
            solo: true,
        });
        expect(mixer.store.output('lead')).toMatchObject({
            mute: false,
            solo: false,
        });
    });

    test('shows its own mute and solo for tracks clicked before it started', () => {
        const { mixer } = mixerOn(SOURCE, tracks());
        mixer.tracks.toggle('lead', 'mute', false);
        const clickMark = mixer.store.trackClickMark;
        // The run's source has lead unmuted, as after a hand edit.
        mixer.commit(tracks(), null, null, clickMark);
        expect(mixer.store.output('lead')?.mute).toBe(false);
    });

    test('keeps only the control clicked while compiling and reconciles gates', () => {
        const { mixer, calls } = mixerOn(SOURCE, tracks());
        const clickMark = mixer.store.trackClickMark;
        mixer.tracks.toggle('bass', 'solo', false);
        calls.length = 0;
        // The compiling patch hand-muted bass and added a new track `pad`.
        const incoming = [
            track('lead'),
            track('bass', { mute: true }),
            track('pad'),
        ];
        mixer.commit(incoming, null, null, clickMark);
        expect(mixer.store.output('bass')).toMatchObject({
            mute: true,
            solo: true,
        });
        // Solo overrides bass's mute (opening its gate) and silences lead & pad.
        expect(calls).toEqual([
            [
                'mute-lead',
                '$signal',
                [{ op: 'set', path: ['value'], value: 0 }],
            ],
            [
                'mute-bass',
                '$signal',
                [{ op: 'set', path: ['value'], value: 5 }],
            ],
            ['mute-pad', '$signal', [{ op: 'set', path: ['value'], value: 0 }]],
        ]);
    });

    test('drops compile-window clicks when switching to another buffer', () => {
        const { mixer } = mixerOn(SOURCE, tracks());
        const clickMark = mixer.store.trackClickMark;
        mixer.tracks.toggle('bass', 'solo', false);
        mixer.commit(tracks(), null, 'buffer-2', clickMark);
        expect(mixer.store.output('bass')).toMatchObject({
            mute: false,
            solo: false,
        });
    });
});
