import { expect, it, vi } from 'vitest';
import { setValue } from '../../../shared/paramOps';

const { setModuleParam } = vi.hoisted(() => ({ setModuleParam: vi.fn() }));
vi.mock('../../electronAPI', () => ({
    default: { synthesizer: { setModuleParam } },
}));

import { setPlayingModuleParam } from '../playingModuleParam';
import { beginSlotRun, recordSlotRun } from '../slotRunState';

it('names the buffer whose patch plays in this window', () => {
    const begin = (sourceId: string) =>
        beginSlotRun({ bufferId: sourceId, source: 'a: $saw(1)', sourceId });
    recordSlotRun(begin('a'));
    const next = begin('b');
    void setPlayingModuleParam('cut', '$signal', setValue(1));
    recordSlotRun(next);
    void setPlayingModuleParam('cut', '$signal', setValue(2));
    expect(setModuleParam.mock.calls).toEqual([
        ['a', 'cut', '$signal', setValue(1)],
        ['b', 'cut', '$signal', setValue(2)],
    ]);
});
