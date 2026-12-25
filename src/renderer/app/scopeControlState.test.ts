import { expect, test, vi } from 'vitest';
import { ScopeControlState } from './scopeControlState';

test('a frame that changes nothing does not notify the controls', () => {
    const state = new ScopeControlState(undefined, [-2, 5]);
    const frame = () => {
        state.setMode('trig');
        state.setTriggerRole('source');
        state.setRange([-2, 5]);
        state.syncTimebaseFromStats(35, null);
        state.setTimebase(35);
        state.setTriggerSource('lane:0');
        state.setChordName('Cmaj');
    };
    frame();
    const shown = state.getSnapshot();
    const listener = vi.fn();
    state.subscribe(listener);

    frame();
    expect(listener).not.toHaveBeenCalled();
    expect(state.getSnapshot()).toBe(shown);

    state.setMode('roll');
    expect(listener).toHaveBeenCalledTimes(1);
});
