import type { SongScript, TranspileResult } from '@shoreline/lang';
import type {
    DslExecuteRequest,
    DSLExecuteResult,
} from '../../shared/ipcTypes';
import type { SongMidiBinding } from '../../shared/song/songMidi';
import type { SongState } from '../../shared/song/songTypes';
import type { MainToSongMessage, SongPress } from '../../song/protocol';
import type { Arrangement } from './songArrangement';
import type { ClockReading, SongClock } from './songClock';
import { SongOwnership } from './songOwnership';
import { runOfSource, SongReturn, type ReturnRun } from './songReturn';
import { MIN_LEAD, nextWholeBar, SUBMIT_AHEAD } from './songGrid';
import { SongValidation, type CueValidator } from './songValidation';

/** A run of the song: a cue, or the hand back of its slots. */
export type SongRunRequest = DslExecuteRequest &
    Required<Pick<DslExecuteRequest, 'filePath' | 'song' | 'trigger'>>;

/** What the song player needs of the app. */
export interface SongPlayerHost {
    compile(text: string): Promise<TranspileResult>;
    conductor: {
        unavailable(): string | null;
        post(msg: MainToSongMessage): void;
    };
    clock: Pick<SongClock, 'now' | 'run' | 'stop'>;
    /** What of `patchPath`'s buffer the engine plays, or null when none of it. */
    playing(patchPath: string): ReturnRun | null;
    readPatch(patchPath: string): Promise<string>;
    /** The text of the scene or node `name` of the patch's history. */
    nodeText(patchPath: string, name: string): Promise<string | null>;
    /** The buffer id runs of `patchPath` play as. */
    sourceIdOf(patchPath: string): string;
    /** Runs `request`, which changes only `slots`, the song's attached slots. */
    execute(
        request: SongRunRequest,
        slots: ReadonlySet<string>,
    ): Promise<DSLExecuteResult>;
    publish(state: SongState): void;
    /**
     * How long before its bar a run must be sent to land on it, when that
     * is longer than `MIN_LEAD`; a cue never starts closer than that.
     */
    leadMs?: number;
    /** Runs a cue's patch for the background check; without it, none runs. */
    validate?: (
        patchPath: string,
        ...args: Parameters<CueValidator>
    ) => ReturnType<CueValidator>;
}

/** The song that plays. */
export interface Active {
    patchPath: string;
    run: Arrangement;
    /** The engine bar song bar 0 is; null until the bar the song's first cue starts the transport on. */
    startBar: number | null;
    /**
     * While the song's first cue switches the transport to the song's patch,
     * which restarts it at bar 0: the furthest bar the transport read
     * before; null otherwise.
     */
    restartPeak: number | null;
    /** Whether the transport played since the song started. */
    heard: boolean;
    /** The patch file's text, the base while none of the patch plays. */
    fileBase: string;
    ownership: SongOwnership;
    returnPoint: SongReturn;
    /** The source of the song's latest run, which buffer runs take its slots from. */
    latest: string | null;
    validation: SongValidation | null;
    /** Every press the song's runs heard, which a reload's run catches its loops up on. */
    presses: SongPress[];
}

/** A song of `patchPath` starting at `reading`, its first run `run`. */
export async function freshActive(
    host: SongPlayerHost,
    patchPath: string,
    run: Arrangement,
    reading: ClockReading,
): Promise<Active> {
    const fileBase = await host.readPatch(patchPath);
    const playing = host.playing(patchPath);
    const returnPoint = new SongReturn(playing ?? runOfSource(fileBase));
    const switching = reading.playing && playing === null;
    return {
        fileBase,
        heard: false,
        latest: null,
        ownership: new SongOwnership((name) => returnPoint.textOf(name)),
        patchPath,
        presses: [],
        returnPoint,
        restartPeak: switching ? reading.bar : null,
        run,
        startBar:
            reading.playing && !switching
                ? nextWholeBar(reading.bar, leadOf(host, reading))
                : null,
        validation: null,
    };
}

/** How many bars ahead of the playhead a cue may start at `reading`'s tempo. */
export const leadOf = (host: SongPlayerHost, reading: ClockReading): number =>
    Math.max(MIN_LEAD, (host.leadMs ?? 0) * reading.barsPerMs);

/**
 * Song bars since the song started. Until its first cue starts the
 * transport, the song stands a bar before its start, where the first cue is
 * due.
 */
export const positionOf = (active: Active, reading: ClockReading): number =>
    active.startBar === null ? -SUBMIT_AHEAD : reading.bar - active.startBar;

/**
 * Notes that the transport reads `reading`: song bar 0 becomes the bar the
 * transport started on, or restarted on when the song's first cue switched
 * the patch it plays.
 */
export function followStart(active: Active, reading: ClockReading): void {
    if (active.startBar !== null || !reading.playing) {
        return;
    }
    const peak = active.restartPeak;
    if (peak === null || reading.bar < peak) {
        active.startBar = Math.floor(reading.bar);
        active.restartPeak = null;
    } else {
        active.restartPeak = reading.bar;
    }
}

/** The state of the song `active` at `reading`, listening to `midi`. */
export function stateOf(
    active: Active,
    reading: ClockReading,
    midi: SongMidiBinding[],
): SongState {
    const { ownership, patchPath, run, startBar } = active;
    const position = positionOf(active, reading);
    return {
        cue: run.cueAt(position),
        detached: ownership.detached,
        error: run.error,
        held: run.time.standing(position).held,
        lines: run.lines,
        midi,
        next: run.nextAt(position),
        owned: ownership.owned,
        patchPath,
        problems: active.validation?.problems ?? [],
        runId: run.runId,
        startBar,
        status: run.status,
        time: run.time.segments(position),
    };
}

/** The buffer as it plays, which cues compose over. */
export const baseOf = (host: SongPlayerHost, active: Active): string =>
    host.playing(active.patchPath)?.source ?? active.fileBase;

/**
 * The background check of `script` over the song `active`, which calls
 * `changed` as its problems change; null when the host runs no check.
 */
export function validationOf(
    host: SongPlayerHost,
    active: Active,
    script: SongScript,
    changed: () => void,
): SongValidation | null {
    const { validate } = host;
    return validate
        ? new SongValidation(script, {
              attached: () => active.ownership.attached(),
              base: () =>
                  host.playing(active.patchPath) ??
                  runOfSource(active.fileBase),
              changed,
              nodeText: (name) => active.run.nodeText(name),
              validate: (source, base) =>
                  validate(active.patchPath, source, base),
          })
        : null;
}
