import { videoTrack } from '../../../shared/video/__tests__/stripState';
import { describe, expect, test, vi } from 'vitest';

import { mixerOn, OTHER_SOURCE, track, unplaced } from './mixerHarness';

const SOURCE = "lead: $sine('c4')\nbass: $saw('c2')\n";
const tracks = () => [track('lead'), track('bass')];

describe('a plain click', () => {
    test('mute sets the engine, prefixes the label and shows muted', () => {
        const { mixer, calls, muteSoloCalls, text } = mixerOn(SOURCE, tracks());
        mixer.tracks.toggle('lead', 'mute', false);
        expect(muteSoloCalls).toEqual([['lead', true, undefined]]);
        expect(calls).toEqual([]);
        expect(text()).toBe("_lead: $sine('c4')\nbass: $saw('c2')\n");
        expect(mixer.store.output('lead')?.mute).toBe(true);
        expect(mixer.store.ghost('lead')).toBeUndefined();
    });

    test('shows the gates the engine reports', async () => {
        const { engine, mixer } = mixerOn(SOURCE, tracks());
        engine.gates = { bass: true, lead: false };
        mixer.tracks.toggle('lead', 'mute', false);
        await vi.waitFor(() =>
            expect(mixer.store.getSnapshot().gates.get('lead')).toBe(false),
        );
        expect(mixer.store.getSnapshot().gates.get('bass')).toBe(true);
    });

    test("drops the engine's gates once another patch is shown", async () => {
        const { engine, mixer } = mixerOn(SOURCE, tracks());
        engine.gates = { lead: false };
        mixer.tracks.toggle('lead', 'mute', false);
        mixer.commit({ ...unplaced(tracks()), gates: { lead: true } });
        await Promise.resolve();
        await Promise.resolve();
        expect(mixer.store.getSnapshot().gates.get('lead')).toBe(true);
    });

    test('keeps the gates it shows when another patch plays', async () => {
        const { engine, mixer } = mixerOn(SOURCE, tracks());
        mixer.commit({
            ...unplaced(tracks()),
            gates: { lead: false },
            updateId: 2,
        });
        engine.gates = { bass: true, lead: true };
        mixer.tracks.toggle('bass', 'mute', false);
        await Promise.resolve();
        await Promise.resolve();
        expect(mixer.store.getSnapshot().gates.get('lead')).toBe(false);
    });

    test('unmute sets the engine again', () => {
        const { mixer, muteSoloCalls, text } = mixerOn(SOURCE, tracks());
        mixer.tracks.toggle('lead', 'mute', false);
        mixer.tracks.toggle('lead', 'mute', false);
        expect(muteSoloCalls.at(-1)).toEqual(['lead', false, undefined]);
        expect(text()).toBe(SOURCE);
    });

    test('solo sets only the solo in the engine', () => {
        const { mixer, muteSoloCalls, text } = mixerOn(SOURCE, tracks());
        mixer.tracks.toggle('bass', 'solo', false);
        expect(muteSoloCalls).toEqual([['bass', undefined, true]]);
        expect(text()).toBe("lead: $sine('c4')\nS_bass: $saw('c2')\n");
        expect(mixer.store.output('bass')?.solo).toBe(true);
    });

    test('a bus has no solo', () => {
        const { mixer, muteSoloCalls, text } = mixerOn(SOURCE, [
            track('lead'),
            track('bass', { isBus: true }),
        ]);
        mixer.tracks.toggle('bass', 'solo', false);
        expect(muteSoloCalls).toEqual([]);
        expect(text()).toBe(SOURCE);
    });

    test('edits its own buffer while the editor shows another', () => {
        const { mixer, muteSoloCalls, other, showOther, text } = mixerOn(
            SOURCE,
            tracks(),
        );
        showOther();
        mixer.tracks.toggle('lead', 'mute', false);
        expect(muteSoloCalls).toHaveLength(1);
        expect(text()).toBe("_lead: $sine('c4')\nbass: $saw('c2')\n");
        expect(other.text()).toBe(OTHER_SOURCE);
    });

    test('reaches the audio alone once its buffer is closed', () => {
        const { mixer, model, muteSoloCalls, other, showOther } = mixerOn(
            SOURCE,
            tracks(),
        );
        showOther();
        model.dispose();
        mixer.tracks.toggle('lead', 'mute', false);
        expect(muteSoloCalls).toHaveLength(1);
        expect(other.text()).toBe(OTHER_SOURCE);
        expect(mixer.store.output('lead')?.mute).toBe(true);
    });
});

describe('a code-only click', () => {
    test('edits the source and ghosts, leaving the audio', () => {
        const { mixer, calls, muteSoloCalls, text } = mixerOn(SOURCE, tracks());
        mixer.tracks.toggle('lead', 'mute', true);
        expect(calls).toEqual([]);
        expect(muteSoloCalls).toEqual([]);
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
        const { mixer, model, showOther } = mixerOn(SOURCE, tracks());
        showOther();
        model.dispose();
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
        mixer.commit({ ...unplaced(tracks()), clickMark });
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
        mixer.commit({ ...unplaced(tracks()), clickMark });
        expect(mixer.store.output('lead')?.mute).toBe(false);
    });

    test('keeps only the control clicked while compiling and refreshes gates', () => {
        const { mixer, muteSoloCalls } = mixerOn(SOURCE, tracks());
        const clickMark = mixer.store.trackClickMark;
        mixer.tracks.toggle('bass', 'solo', false);
        muteSoloCalls.length = 0;
        // The compiling patch hand-muted bass and added a new track `pad`.
        const incoming = [
            track('lead'),
            track('bass', { mute: true }),
            track('pad'),
        ];
        mixer.commit({ ...unplaced(incoming), clickMark });
        expect(mixer.store.output('bass')).toMatchObject({
            mute: true,
            solo: true,
        });
        // The engine reads back bass's kept solo with the patch's own mute.
        expect(muteSoloCalls).toEqual([['bass', true, true]]);
    });

    test('drops compile-window clicks when switching to another buffer', () => {
        const { mixer } = mixerOn(SOURCE, tracks());
        const clickMark = mixer.store.trackClickMark;
        mixer.tracks.toggle('bass', 'solo', false);
        mixer.commit({
            ...unplaced(tracks()),
            clickMark,
            sourceId: 'buffer-2',
        });
        expect(mixer.store.output('bass')).toMatchObject({
            mute: false,
            solo: false,
        });
    });
});

describe("a peer's click", () => {
    test('sets the engine as a local click does, without editing the source', async () => {
        const { engine, mixer, muteSoloCalls, text } = mixerOn(
            SOURCE,
            tracks(),
        );
        engine.gates = { bass: true, lead: false };
        mixer.applyRemote('bass', { prop: 'solo', type: 'state', value: true });
        expect(muteSoloCalls).toEqual([['bass', undefined, true]]);
        expect(text()).toBe(SOURCE);
        expect(mixer.store.output('bass')?.solo).toBe(true);
        await vi.waitFor(() =>
            expect(mixer.store.getSnapshot().gates.get('lead')).toBe(false),
        );
    });

    test('never solos a bus', () => {
        const { mixer, muteSoloCalls } = mixerOn(SOURCE, [
            track('lead'),
            track('bass', { isBus: true }),
        ]);
        mixer.applyRemote('bass', { prop: 'solo', type: 'state', value: true });
        expect(muteSoloCalls).toEqual([]);
    });
});

describe('a picture', () => {
    const PICTURES =
        "bass: $saw('c2')\nback: $v.osc(9)\ntrail$1: $v.src(1)\nshape: $v.shape()\n";
    const pictures = () => [
        videoTrack('back'),
        videoTrack('trail', { picture: 1 }),
        videoTrack('shape'),
    ];
    const mixed = () => mixerOn(PICTURES, [track('bass')], pictures());

    test.each([
        ['mute', '_', ['trail', true, undefined]],
        ['solo', 'S_', ['trail', undefined, true]],
    ] as const)(
        'takes a %s as a sound does, and keeps its number in its label',
        (prop, prefix, call) => {
            const { mixer, muteSoloCalls, text } = mixed();
            mixer.tracks.toggle('trail', prop, false);
            expect(muteSoloCalls).toEqual([call]);
            expect(text()).toBe(
                PICTURES.replace('trail$1', `${prefix}trail$1`),
            );
            expect(mixer.store.getSnapshot()).toMatchObject({
                outputs: [track('bass')],
                videoStrips: [
                    videoTrack('back'),
                    videoTrack('trail', { [prop]: true, picture: 1 }),
                    videoTrack('shape'),
                ],
            });
            mixer.tracks.toggle('trail', prop, false);
            expect(text()).toBe(PICTURES);
        },
    );

    test('shows by what the engine says alone, whatever is soloed', async () => {
        const { engine, mixer } = mixed();
        // Not what the solo comes to, so that only the engine can say it.
        engine.gates = { back: true, bass: false, shape: false, trail: true };
        mixer.tracks.toggle('back', 'solo', false);
        expect(mixer.store.getSnapshot().gates.size).toBe(0);
        await vi.waitFor(() =>
            expect(Object.fromEntries(mixer.store.getSnapshot().gates)).toEqual(
                engine.gates,
            ),
        );
    });

    test('keeps its group in its label', () => {
        const source = 'dot$shapes: $v.shape(0.1)\nshapes$1: $v.group()\n';
        const { mixer, text } = mixerOn(
            source,
            [],
            [
                videoTrack('dot', { group: 'shapes', picture: 1 }),
                videoTrack('shapes', { isGroup: true, picture: 1 }),
            ],
        );
        mixer.tracks.toggle('dot', 'solo', false);
        mixer.tracks.toggle('shapes', 'mute', false);
        expect(text()).toBe(
            'S_dot$shapes: $v.shape(0.1)\n_shapes$1: $v.group()\n',
        );
    });

    test('is found in the code as its label moves', () => {
        const { mixer, text, type } = mixed();
        type(0, '// intro\n');
        expect(mixer.edits.labelOffset('shape')).toBe(text().indexOf('shape'));
        mixer.tracks.toggle('shape', 'mute', false);
        expect(text()).toBe(
            `// intro\n${PICTURES.replace('shape:', '_shape:')}`,
        );
    });

    test('keeps a code-only click as a ghost, without reaching the engine', () => {
        const { mixer, muteSoloCalls, text } = mixed();
        mixer.tracks.toggle('back', 'solo', true);
        expect(muteSoloCalls).toEqual([]);
        expect(text()).toBe(PICTURES.replace('back', 'S_back'));
        expect(mixer.store.strip('back')?.solo).toBe(false);
        expect(mixer.store.ghost('back')).toEqual({ solo: true });
    });

    test('keeps a click made while a patch compiled or waited', () => {
        const { mixer, muteSoloCalls } = mixed();
        const clickMark = mixer.store.trackClickMark;
        mixer.tracks.toggle('back', 'solo', false);
        muteSoloCalls.length = 0;
        mixer.commit({
            ...unplaced(
                [track('bass')],
                [videoTrack('dust'), videoTrack('back', { mute: true })],
            ),
            clickMark,
            gates: { back: false, dust: true },
        });
        expect(mixer.store.strip('back')).toEqual(
            videoTrack('back', { mute: true, solo: true }),
        );
        expect(mixer.store.strip('dust')).toEqual(videoTrack('dust'));
        // Reads back what the solo leaves showing in the new patch.
        expect(muteSoloCalls).toEqual([['back', true, true]]);
    });

    test('keeps the click when the patch turns it into a sound, and back', () => {
        const { mixer } = mixed();
        let clickMark = mixer.store.trackClickMark;
        mixer.tracks.toggle('back', 'mute', false);
        mixer.commit({ ...unplaced([track('back')]), clickMark });
        expect(mixer.store.output('back')?.mute).toBe(true);
        clickMark = mixer.store.trackClickMark;
        mixer.tracks.toggle('back', 'mute', false);
        mixer.commit({
            ...unplaced([], [videoTrack('back', { mute: true })]),
            clickMark,
        });
        expect(mixer.store.strip('back')).toEqual(videoTrack('back'));
    });

    test("takes a peer's click, leaving the code to the session", () => {
        const { mixer, muteSoloCalls, text } = mixed();
        mixer.applyRemote('trail', {
            prop: 'solo',
            type: 'state',
            value: true,
        });
        expect(muteSoloCalls).toEqual([['trail', undefined, true]]);
        expect(mixer.store.strip('trail')?.solo).toBe(true);
        expect(text()).toBe(PICTURES);
    });
});
