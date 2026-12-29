import { expect, test } from 'vitest';

import { videoTrack } from '../../../shared/video/__tests__/stripState';
import { mixerOn, track, unplaced } from './mixerHarness';

test('a folded group stays folded through patch updates', () => {
    const { mixer } = mixerOn('', [track('drums', { isGroup: true })]);
    mixer.store.toggleFold('drums');
    expect(mixer.store.getSnapshot().folded.has('drums')).toBe(true);
    mixer.commit(unplaced([track('drums', { isGroup: true })]));
    expect(mixer.store.getSnapshot().folded.has('drums')).toBe(true);
    mixer.store.toggleFold('drums');
    expect(mixer.store.getSnapshot().folded.has('drums')).toBe(false);
});

test('a fold notifies subscribers', () => {
    const { mixer } = mixerOn('', []);
    let notified = 0;
    mixer.store.subscribe(() => notified++);
    mixer.store.toggleFold('drums');
    expect(notified).toBe(1);
});

test('a strip of either mixer is found by its key', () => {
    const { mixer } = mixerOn('', [track('bass')], [videoTrack('back')]);
    expect(mixer.store.strip('bass')).toEqual(track('bass'));
    expect(mixer.store.strip('back')).toEqual(videoTrack('back'));
    expect(mixer.store.strip('lead')).toBeUndefined();
    expect(mixer.store.output('back')).toBeUndefined();
});
