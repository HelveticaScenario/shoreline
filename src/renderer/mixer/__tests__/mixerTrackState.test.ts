import { describe, expect, test, vi } from 'vitest';

import { mixerOn, OTHER_SOURCE, track } from './mixerHarness';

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
        mixer.commit(tracks(), null, null, null, null, { lead: true });
        await Promise.resolve();
        await Promise.resolve();
        expect(mixer.store.getSnapshot().gates.get('lead')).toBe(true);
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
        mixer.commit(incoming, null, null, clickMark);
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
        mixer.commit(tracks(), null, 'buffer-2', clickMark);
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
