import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SongMidiEvent } from '../../../shared/song/songMidi';
import {
    STOPPED_SONG,
    type SongControl,
    type SongState,
} from '../../../shared/song/songTypes';
import { CC_FORWARD_MS, sessionSongControls } from '../songSessionControls';

const ROOT = '/ws';
const relPath = (filePath: string) =>
    filePath.startsWith(`${ROOT}/`) ? filePath.slice(ROOT.length + 1) : null;

function controlsIn(options: { connected: boolean; song?: SongState }) {
    const songControl = vi.fn(async (_control: SongControl) => ({
        refusal: null,
    }));
    const controls = sessionSongControls({
        filePath: (rel) => `${ROOT}/${rel}`,
        relPath,
        session: {
            getSnapshot: () => ({ song: options.song }),
            isConnected: () => options.connected,
            songControl,
        },
    });
    return { controls, songControl };
}

describe("a session's song as this app plays it", () => {
    it('is none outside a session', () => {
        expect(controlsIn({ connected: false }).controls()).toBeNull();
    });

    it('asks the host for each control by workspace path', async () => {
        const { controls, songControl } = controlsIn({ connected: true });
        const song = controls()!;
        expect(await song.start(`${ROOT}/acid.sl`, 'ignored')).toBeNull();
        await song.stop(`${ROOT}/acid.sl`, 'NextBeat');
        await song.reattach(`${ROOT}/acid.sl`, 'bass');
        await song.hold(`${ROOT}/acid.sl`, 'NextBar');
        await song.resume(`${ROOT}/acid.sl`, 'NextBeat');
        expect(await song.step(`${ROOT}/acid.sl`, 'NextBar')).toBeNull();
        const script =
            "export async function arrange() {\n    await cue('a');\n}";
        expect(await song.seek(`${ROOT}/acid.sl`, script, 2)).toBeNull();
        expect(songControl.mock.calls.map(([control]) => control)).toEqual([
            { action: 'run', path: 'acid.sl' },
            { action: 'stop', path: 'acid.sl', trigger: 'NextBeat' },
            { action: 'reattach', path: 'acid.sl', slot: 'bass' },
            { action: 'hold', path: 'acid.sl', trigger: 'NextBar' },
            { action: 'resume', path: 'acid.sl', trigger: 'NextBeat' },
            { action: 'step', path: 'acid.sl', trigger: 'NextBar' },
            {
                action: 'seek',
                line: 2,
                lines: [{ hash: expect.any(String), line: 2 }],
                path: 'acid.sl',
            },
        ]);
    });

    it("answers Hold and Resume with the host's refusal", async () => {
        const { controls, songControl } = controlsIn({ connected: true });
        const refusal = { message: 'This session plays no songs.' };
        songControl.mockResolvedValue({ refusal } as never);
        expect(await controls()!.hold(`${ROOT}/acid.sl`, 'NextBar')).toEqual(
            refusal,
        );
        expect(await controls()!.resume(`${ROOT}/acid.sl`, 'NextBar')).toEqual(
            refusal,
        );
    });

    it('refuses a patch outside the workspace without asking', async () => {
        const { controls, songControl } = controlsIn({ connected: true });
        expect(await controls()!.start('/elsewhere/acid.sl', '')).toEqual({
            message: "This patch is not in the session's workspace.",
        });
        expect(await controls()!.seek('/elsewhere/acid.sl', '', 3)).toEqual({
            message: "This patch is not in the session's workspace.",
        });
        expect(await controls()!.hold('/elsewhere/acid.sl', 'NextBar')).toEqual(
            { message: "This patch is not in the session's workspace." },
        );
        expect(
            await controls()!.resume('/elsewhere/acid.sl', 'NextBar'),
        ).toEqual({ message: "This patch is not in the session's workspace." });
        expect(songControl).not.toHaveBeenCalled();
    });

    it("shows the host's state with this app's path for its patch", () => {
        const playing: SongState = {
            ...STOPPED_SONG,
            owned: ['bass'],
            patchPath: 'acid.sl',
            status: 'playing',
        };
        expect(
            controlsIn({ connected: true, song: playing }).controls()!.state(),
        ).toEqual({ ...playing, patchPath: `${ROOT}/acid.sl` });
        expect(controlsIn({ connected: true }).controls()!.state()).toEqual(
            STOPPED_SONG,
        );
    });
});

describe("a session's song as this app's controller drives it", () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    const press: SongMidiEvent = {
        bar: 4.25,
        channel: 1,
        device: 'Pads',
        kind: 'press',
        number: 36,
        value: 100,
    };
    const knob = (value: number, number = 74): SongMidiEvent => ({
        ...press,
        kind: 'change',
        number,
        value,
    });
    const sent = (songControl: ReturnType<typeof controlsIn>['songControl']) =>
        songControl.mock.calls.map(([control]) => control);

    it('sends each press and release to the host as it comes, without waiting for an answer', () => {
        const { controls, songControl } = controlsIn({ connected: true });
        songControl.mockReturnValue(new Promise(() => {}));
        const release = { ...press, kind: 'release' as const, value: 0 };
        controls()!.midi(press);
        controls()!.midi(press);
        controls()!.midi(release);
        expect(sent(songControl)).toEqual([
            { action: 'midi', event: press },
            { action: 'midi', event: press },
            { action: 'midi', event: release },
        ]);
    });

    it('ignores a host that refuses an event or is gone', async () => {
        const { controls, songControl } = controlsIn({ connected: true });
        songControl.mockRejectedValue(new Error('Not connected'));
        controls()!.midi(press);
        await Promise.resolve();
        expect(songControl).toHaveBeenCalledTimes(1);
    });

    it("sends a turning controller's first change at once, then its latest every 20 ms", () => {
        vi.useFakeTimers();
        const { controls, songControl } = controlsIn({ connected: true });
        const song = controls()!;
        song.midi(knob(10));
        song.midi(knob(11));
        song.midi(knob(12));
        song.midi(knob(50, 75));
        expect(sent(songControl)).toEqual([
            { action: 'midi', event: knob(10) },
            { action: 'midi', event: knob(50, 75) },
        ]);
        vi.advanceTimersByTime(CC_FORWARD_MS);
        expect(sent(songControl).slice(2)).toEqual([
            { action: 'midi', event: knob(12) },
        ]);
        song.midi(knob(13));
        vi.advanceTimersByTime(CC_FORWARD_MS - 1);
        expect(songControl).toHaveBeenCalledTimes(3);
        vi.advanceTimersByTime(1);
        expect(sent(songControl).slice(3)).toEqual([
            { action: 'midi', event: knob(13) },
        ]);
        vi.advanceTimersByTime(CC_FORWARD_MS * 2);
        song.midi(knob(14));
        expect(sent(songControl).slice(4)).toEqual([
            { action: 'midi', event: knob(14) },
        ]);
        vi.advanceTimersByTime(CC_FORWARD_MS * 4);
        expect(songControl).toHaveBeenCalledTimes(5);
    });

    it('sends the changes waiting before a note first, in the order they came', () => {
        vi.useFakeTimers();
        const { controls, songControl } = controlsIn({ connected: true });
        const song = controls()!;
        song.midi(knob(10));
        song.midi(knob(100));
        song.midi(press);
        expect(sent(songControl)).toEqual([
            { action: 'midi', event: knob(10) },
            { action: 'midi', event: knob(100) },
            { action: 'midi', event: press },
        ]);
        vi.advanceTimersByTime(CC_FORWARD_MS * 4);
        expect(songControl).toHaveBeenCalledTimes(3);
    });

    it('keeps each channel and device of a controller apart', () => {
        vi.useFakeTimers();
        const { controls, songControl } = controlsIn({ connected: true });
        const song = controls()!;
        const other = [
            { ...knob(1), channel: 2 },
            { ...knob(2), device: 'Knobs' },
            knob(3),
        ];
        other.forEach((event) => song.midi(event));
        expect(sent(songControl)).toEqual(
            other.map((event) => ({ action: 'midi', event })),
        );
    });
});
