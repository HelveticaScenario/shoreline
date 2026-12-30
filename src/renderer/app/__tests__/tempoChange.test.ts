import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { commitControl, sendLiveControl, setModuleParam } = vi.hoisted(() => ({
    commitControl: vi.fn(),
    sendLiveControl: vi.fn(async () => {}),
    setModuleParam: vi.fn(),
}));
vi.mock('../../electronAPI', () => ({
    default: { synthesizer: { setModuleParam } },
}));

import './realTextModel';
import { boundTextModel } from '../../session/__tests__/boundTextModel';
import * as sessionBridge from '../../session/sessionBridge';
import {
    beginSlotRun,
    clearSlotRunState,
    getSlotRunState,
    recordSlotRun,
} from '../slotRunState';
import { TAP_GAP_MS } from '../tapTempo';
import { TempoChanges } from '../tempoChange';

const SONG = '/ws/song.sl';
const SOURCE = "$setTempo(120)\nbass: $saw('c2')\n";
const at = (bpm: number) => SOURCE.replace('120', String(bpm));

const play = (source: string) =>
    recordSlotRun(beginSlotRun({ bufferId: SONG, source, sourceId: 'song' }));

/** Tempo changes with `source` open as the song and shown. */
function open(source: string | null) {
    const document = source === null ? null : boundTextModel(source);
    const changes = new TempoChanges();
    const showError = vi.fn();
    const showTempo = vi.fn();
    return {
        change: (bpm: number) =>
            changes.change(bpm, {
                activeBufferId: SONG,
                editor: null,
                modelOf: (id) => (id === SONG && document?.model) || null,
                showError,
                showTempo,
            }),
        document,
        showError,
        showTempo,
    };
}

const TEMPO_90 = [
    'song',
    'ROOT_CLOCK',
    '_clock',
    [{ op: 'set', path: ['tempo'], value: 90 }],
];

beforeEach(() => {
    vi.useFakeTimers();
    clearSlotRunState();
});
afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe('a tapped tempo', () => {
    it('changes what plays and its code, which then waits for no update', async () => {
        const song = open(SOURCE);
        play(SOURCE);
        await song.change(90);
        expect(setModuleParam.mock.calls).toEqual([TEMPO_90]);
        expect(song.document!.model.getValue()).toBe(at(90));
        expect(getSlotRunState().source).toBe(at(90));
    });

    it('is one undo step for a run of taps', async () => {
        const song = open(SOURCE);
        play(SOURCE);
        await song.change(80);
        await song.change(85);
        await song.change(90);
        vi.advanceTimersByTime(TAP_GAP_MS);
        await song.change(100);
        vi.advanceTimersByTime(TAP_GAP_MS);
        song.document!.undo();
        expect(song.document!.model.getValue()).toBe(at(90));
        song.document!.undo();
        expect(song.document!.model.getValue()).toBe(SOURCE);
    });

    it('is added to code that sets none, once', async () => {
        const song = open("bass: $saw('c2')\n");
        await song.change(80);
        await song.change(90);
        expect(song.document!.model.getValue()).toBe(
            "bass: $saw('c2')\n$setTempo(90)\n",
        );
    });

    it('changes only the code and the header while nothing plays', async () => {
        const song = open(SOURCE);
        await song.change(90);
        expect(setModuleParam).not.toHaveBeenCalled();
        expect(song.document!.model.getValue()).toBe(at(90));
        expect(song.showTempo).toHaveBeenCalledWith(90);
    });

    it('changes what plays when its buffer is closed', async () => {
        const song = open(null);
        play(SOURCE);
        await song.change(90);
        expect(setModuleParam.mock.calls).toEqual([TEMPO_90]);
    });

    it('says so where the code works its tempo out', async () => {
        const source = SOURCE.replace('120', '60 * 2');
        const song = open(source);
        play(source);
        await song.change(90);
        expect(setModuleParam).not.toHaveBeenCalled();
        expect(song.document!.model.getValue()).toBe(source);
        expect(song.showError).toHaveBeenCalledOnce();
    });
});

describe('a tapped tempo in a session', () => {
    const intent = { bufferPath: 'song.sl', kind: 'tempo', value: 90 };
    beforeEach(() => {
        vi.spyOn(sessionBridge, 'activeSessionBufferPath').mockReturnValue(
            'song.sl',
        );
        vi.stubGlobal('window', {
            electronAPI: { session: { commitControl, sendLiveControl } },
        });
    });

    it('goes to the host, and then to every peer', async () => {
        commitControl.mockResolvedValue({ applied: true });
        const song = open(SOURCE);
        play(SOURCE);
        await song.change(90);
        expect(commitControl.mock.calls).toEqual([[intent]]);
        expect(sendLiveControl.mock.calls).toEqual([[intent]]);
        expect(setModuleParam).not.toHaveBeenCalled();
        expect(getSlotRunState().source).toBe(at(90));
    });

    it('reaches no peer when the host refuses it', async () => {
        commitControl.mockResolvedValue({ applied: false, reason: 'missing' });
        const song = open(SOURCE);
        play(SOURCE);
        await song.change(90);
        expect(sendLiveControl).not.toHaveBeenCalled();
        expect(song.showError).toHaveBeenCalledOnce();
    });
});
