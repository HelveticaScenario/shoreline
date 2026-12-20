import { API } from 'typescript-7/sync';
import { transpiledCode } from '../../lsp/runtimeCompiler';
import { SONG_TRANSPILE_OPTIONS } from '../../lsp/transpileOptions';
import type { SongMidiEvent } from '../../shared/song/songMidi';
import { Conductor } from '../conductor';
import type { SongPress, SongToMainMessage } from '../protocol';

let api: API | null = null;

/** Ends the compiler the conductor tests share. */
export function closeCompiler(): void {
    api?.close();
    api = null;
}

function compile(script: string): { code: string; sourceMap: string } {
    api ??= new API();
    const result = transpiledCode(
        api.transpileModule(script, SONG_TRANSPILE_OPTIONS),
    );
    if (result.status !== 'ok') {
        throw new Error(result.status);
    }
    return { code: result.jsCode, sourceMap: result.sourceMapText };
}

/** A MIDI event of `kind` for note or controller `number`, with the rest defaulted. */
export const midiEvent = (
    kind: SongMidiEvent['kind'],
    number: number,
    fields: Partial<SongMidiEvent> = {},
): SongMidiEvent => ({
    bar: 0,
    channel: 1,
    device: 'Pads',
    kind,
    number,
    value: kind === 'release' ? 0 : 100,
    ...fields,
});

/**
 * A conductor and what it sent, running `script` as run 1 from `position`
 * with a sync timeout of `timeoutMs`, after the song heard `presses`, or
 * seeking the first cue on line `seek` past at most `seekMaxCues` cues;
 * `landed`, replaying a song a seek started at that arrangement bar.
 */
export function conduct(
    script: string,
    position = -0.5,
    timeoutMs = 100,
    presses: SongPress[] = [],
    seek?: number,
    landed?: number,
    seekMaxCues?: number,
) {
    const sent: SongToMainMessage[] = [];
    const conductor = new Conductor(
        (msg) => sent.push(msg),
        timeoutMs,
        seekMaxCues,
    );
    conductor.handle({
        beatsPerBar: 4,
        position,
        presses,
        runId: 1,
        type: 'run',
        ...compile(script),
        ...(seek === undefined ? {} : { seek: { line: seek } }),
        ...(landed === undefined ? {} : { landed }),
    });
    const clock = (to: number) =>
        conductor.handle({
            beatsPerBar: 4,
            position: to,
            runId: 1,
            type: 'clock',
        });
    /** Delivers `event` as pressed or turned at `at`, song bar `song`. */
    const midi = (event: SongMidiEvent, at: number, song = at) =>
        conductor.handle({ event, position: at, runId: 1, song, type: 'midi' });
    const cues = () =>
        sent.flatMap((msg) =>
            msg.type === 'cue' ? [[msg.ref, msg.at, msg.bars, msg.line]] : [],
        );
    const ofType = <T extends SongToMainMessage['type']>(type: T) =>
        sent.filter(
            (msg): msg is Extract<SongToMainMessage, { type: T }> =>
                msg.type === type,
        );
    return { clock, conductor, cues, midi, ofType, sent };
}
