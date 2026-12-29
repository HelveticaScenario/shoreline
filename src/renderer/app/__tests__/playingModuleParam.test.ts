import { expect, it, vi } from 'vitest';
import { setValue } from '../../../shared/paramOps';

const { setMixerMuteSolo, setModuleParam, setVideoStrip } = vi.hoisted(() => ({
    setMixerMuteSolo: vi.fn(),
    setModuleParam: vi.fn(),
    setVideoStrip: vi.fn(),
}));
vi.mock('../../electronAPI', () => ({
    default: {
        synthesizer: { setMixerMuteSolo, setModuleParam, setVideoStrip },
    },
}));

import {
    setPlayingModuleParam,
    setPlayingMuteSolo,
    setPlayingVideoStrip,
} from '../playingModuleParam';
import { beginSlotRun, recordSlotRun } from '../slotRunState';

it('names the buffer whose patch plays in this window', () => {
    const begin = (sourceId: string) =>
        beginSlotRun({ bufferId: sourceId, source: 'a: $saw(1)', sourceId });
    recordSlotRun(begin('a'));
    const next = begin('b');
    void setPlayingModuleParam('cut', '$signal', setValue(1));
    void setPlayingMuteSolo(1, 'bass', true);
    void setPlayingVideoStrip('back', { blend: 'add' });
    recordSlotRun(next);
    void setPlayingVideoStrip(null, { levels: { opacity: 0 } }, 0.08);
    void setPlayingModuleParam('cut', '$signal', setValue(2));
    void setPlayingMuteSolo(2, 'bass', undefined, true);
    expect(setModuleParam.mock.calls).toEqual([
        ['a', 'cut', '$signal', setValue(1)],
        ['b', 'cut', '$signal', setValue(2)],
    ]);
    expect(setMixerMuteSolo.mock.calls).toEqual([
        ['a', 1, 'bass', true],
        ['b', 2, 'bass', undefined, true],
    ]);
    expect(setVideoStrip.mock.calls).toEqual([
        ['a', 'back', { blend: 'add' }],
        ['b', null, { levels: { opacity: 0 } }, 0.08],
    ]);
});
