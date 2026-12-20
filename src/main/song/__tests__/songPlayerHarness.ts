import { API } from 'typescript-7/sync';
import { transpiledCode } from '../../../lsp/runtimeCompiler';
import { SONG_TRANSPILE_OPTIONS } from '../../../lsp/transpileOptions';
import type {
    DslExecuteRequest,
    DSLExecuteResult,
} from '../../../shared/ipcTypes';
import type { SongState } from '../../../shared/song/songTypes';
import { Conductor } from '../../../song/conductor';
import type { MainToSongMessage } from '../../../song/protocol';
import {
    ledgerWithEngine,
    recordWhole,
} from '../../__tests__/updateLedgerFixture';
import { SongClock, type ClockReading } from '../songClock';
import { SongPlayer } from '../songPlayer';
import type { CueValidator } from '../songValidation';

let api: API | null = null;

/** Ends the compiler the harnesses share. */
export function closeCompiler(): void {
    api?.close();
    api = null;
}

/** Compiles a song script as the language server does. */
export async function compileSong(text: string) {
    api ??= new API();
    return transpiledCode(api.transpileModule(text, SONG_TRANSPILE_OPTIONS));
}

export const FILE = '/ws/acid.sl';
export const BUFFER = 'buffer-1';

/** Lets the conductor's messages and the player's async work settle. */
export async function settle(): Promise<void> {
    for (let i = 0; i < SETTLE_TURNS; i++) {
        await turn();
    }
}

const SETTLE_TURNS = 10;
const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * A song player over a fake engine: a real `UpdateLedger` records each run,
 * the conductor runs in process, each of its messages reaching the player
 * as a task of its own, as over the port, and the test moves the transport.
 */
export function songHarness(options: {
    file: string;
    scenes: Record<string, string>;
    /** The buffer run playing when the song starts; none leaves the transport stopped. */
    playing?: string;
    bar?: number;
    /** Runs whose source contains this are refused. */
    refuse?: string;
    /** The background check's run of a cue's patch; none runs no check. */
    validate?: CueValidator;
    /** How long before its bar a run must be sent (`SongPlayerHost.leadMs`). */
    leadMs?: number;
}) {
    const { ledger } = ledgerWithEngine();
    const reading: ClockReading = {
        bar: options.bar ?? 0,
        barsPerMs: 0.0005,
        beatsPerBar: 4,
        playing: options.playing !== undefined,
    };
    let timer: (() => void) | null = null;
    /** How long the song last asked to sleep before its next tick. */
    let wakeMs = 0;
    let wakes = 0;
    /** Conductor messages on their way to the player. */
    let delivering = 0;
    const clock = new SongClock(() => ({ ...reading }), {
        clearTimeout: (handle) => {
            if (timer === handle) {
                timer = null;
            }
        },
        setTimeout: (run, ms) => {
            wakeMs = ms;
            wakes++;
            return (timer = run);
        },
    });
    let nextId = 1;
    /** Every run that reached the engine, in order. */
    const runs: DslExecuteRequest[] = [];
    const states: SongState[] = [];
    /** Every message the player sent the conductor. */
    const posted: MainToSongMessage[] = [];
    const execute = async (
        request: DslExecuteRequest,
    ): Promise<DSLExecuteResult> => {
        if (options.refuse && request.source.includes(options.refuse)) {
            return { errorMessage: 'The patch was refused', success: false };
        }
        runs.push(request);
        const updateId = nextId++;
        recordWhole(ledger, request.sourceId, request.source, updateId);
        return { success: true, updateId };
    };
    if (options.playing !== undefined) {
        void execute({
            filePath: FILE,
            source: options.playing,
            sourceId: BUFFER,
        });
    }
    const conductor = new Conductor((msg) => {
        if (msg.type !== 'pong') {
            delivering++;
            setImmediate(() => {
                delivering--;
                player.handle(msg);
            });
        }
    }, 200);
    const player: SongPlayer = new SongPlayer({
        clock,
        compile: compileSong,
        conductor: {
            post: (msg) => {
                posted.push(msg);
                conductor.handle(msg);
            },
            unavailable: () => null,
        },
        execute,
        nodeText: async (_patchPath, name) => options.scenes[name] ?? null,
        playing: (patchPath) =>
            patchPath === options.file ? ledger.latestRun(BUFFER) : null,
        publish: (state) => states.push(state),
        readPatch: async () => options.playing ?? '',
        sourceIdOf: () => BUFFER,
        ...(options.leadMs === undefined ? {} : { leadMs: options.leadMs }),
        ...(options.validate
            ? {
                  validate: (
                      _patchPath: string,
                      ...args: Parameters<CueValidator>
                  ) => options.validate!(...args),
              }
            : {}),
    });

    const progress = () =>
        `${posted.length} ${runs.length} ${states.length} ${wakes} ${delivering}`;
    /**
     * `settle`, ending early once two turns in a row leave nothing on its
     * way to the player and change nothing the player shows.
     */
    const settleQuiet = async (): Promise<void> => {
        let quiet = 0;
        for (let i = 0; i < SETTLE_TURNS && quiet < 2; i++) {
            const before = progress();
            await turn();
            quiet = delivering === 0 && progress() === before ? quiet + 1 : 0;
        }
    };

    return {
        player,
        posted,
        runs,
        states,
        reading,
        /** The engine bar the song asked to tick at next, at the tempo now. */
        wakeBar: () => reading.bar + wakeMs * reading.barsPerMs,
        /** Moves the transport to `bar` and wakes the song. */
        async advance(bar: number): Promise<void> {
            reading.bar = bar;
            await settleQuiet();
            const run = timer;
            timer = null;
            run?.();
            await settleQuiet();
        },
        settle: settleQuiet,
        /** Runs `source` from the buffer as the app does while the song plays. */
        async userRun(source: string): Promise<DslExecuteRequest> {
            const overlaid = player.overlay({
                filePath: FILE,
                source,
                sourceId: BUFFER,
            });
            const result = await execute(overlaid.request);
            if (result.success) {
                overlaid.landed();
            }
            return overlaid.request;
        },
    };
}
