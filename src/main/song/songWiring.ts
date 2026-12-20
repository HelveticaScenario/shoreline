import { z } from 'zod';
import type { TranspileResult } from '@shoreline/lang';
import type { Synthesizer } from '@modular/core';
import type {
    DslExecuteRequest,
    DSLExecuteResult,
} from '../../shared/ipcTypes';
import type { SessionSnapshot } from '../../shared/sessionTypes';
import type { SemanticControlIntent } from '../../shared/sessionTypes';
import { songSlotsOf } from '../../shared/song/songSlots';
import type { SongState } from '../../shared/song/songTypes';
import type { SongContext } from '../../lsp/protocol';
import type { AuditionReturns } from '../audition/auditionReturns';
import { latestBufferRun } from '../committedSlots';
import type { HistoryReader } from '../history/historyAccess';
import type { SlotRegistry } from '../dsl/slotRegistry';
import type { LiveControlCommitOptions } from '../session/hostCommittedControl';
import type { PlaybackValidationResult } from '../session/sessionTypesInternal';
import type { UpdateLedger } from '../updateLedger';
import { movedFile } from '../history/historyRenames';
import { readingOf, SongClock } from './songClock';
import { SongContexts } from './songContext';
import {
    registerSongIpc,
    type RegisterSongIPCHandler,
    type SongControls,
} from './songIpc';
import type { SongPlayerHost } from './songActive';
import { SongMidiInput } from './songMidiInput';
import type { ConductorMessage } from './songPending';
import { SongPlayer } from './songPlayer';
import { cueRefSchema, previewCue } from './songPreview';
import { SongSupervisor } from './songSupervisor';
import { candidateValidator } from './songValidation';

export interface SongWiringDeps {
    synth: Pick<
        Synthesizer,
        'getTransportState' | 'listenSongMidi' | 'setSongMidiBindings'
    >;
    ledger: Pick<UpdateLedger, 'latestRun'>;
    returns: Pick<AuditionReturns, 'returnPoint'>;
    history: HistoryReader;
    /** The histories this window shows: the host's while a session guest. */
    shownHistory: () => HistoryReader;
    /** Tells the language server what a song script's cues can name, or to stop. */
    lsp: {
        updateSongContext: (context: SongContext) => void;
        forgetSongContext: (songUri: string) => void;
    };
    compile: (text: string) => Promise<TranspileResult>;
    readPatch: (patchPath: string) => Promise<string>;
    /** Runs `request` as `executeDsl` does, past the song. */
    execute: (request: DslExecuteRequest) => Promise<DSLExecuteResult>;
    /** Runs a candidate patch of `patchPath` as a session host validates a run. */
    validate: (
        patchPath: string,
        source: string,
        registry: SlotRegistry,
    ) => Promise<PlaybackValidationResult>;
    /** The session's song while one is connected, which the IPC then plays. */
    session: () => SongControls | null;
    publish: (state: SongState) => void;
}

/** A song player the conductor's messages reach. */
type ConductorListener = Pick<SongPlayer, 'handle' | 'lost'>;

/** What a session host's song shares with the app's: the compiler and the conductor. */
export interface SessionSongBridge {
    compile: (text: string) => Promise<TranspileResult>;
    conductor: SongPlayerHost['conductor'];
    /** Sends the conductor's messages to `player` too, until the returned call. */
    listen: (player: ConductorListener) => () => void;
}

/** The text of scene or node `name` of the history of `patchPath`. */
export async function nodeTextOf(
    history: HistoryReader,
    patchPath: string,
    name: string,
): Promise<string | null> {
    const rows = (await history.view(patchPath))?.rows ?? [];
    const row =
        rows.find(({ scenes }) => scenes.includes(name)) ??
        rows.find(({ id }) => id === name);
    return row ? history.source(patchPath, row.id) : null;
}

/** The song player and the conductor process, as the app runs them. */
export function createSongWiring(deps: SongWiringDeps) {
    /** The buffer id each patch file was last run from. */
    const sourceIds = new Map<string, string>();
    const sourceIdOf = (patchPath: string) =>
        sourceIds.get(patchPath) ?? patchPath;
    /** The players the conductor's messages reach; each drops other runs' messages. */
    const listeners = new Set<ConductorListener>();
    const supervisor = new SongSupervisor(
        (msg: ConductorMessage) => listeners.forEach((l) => l.handle(msg)),
        (reason) => listeners.forEach((l) => l.lost(reason)),
    );
    const midiInput = new SongMidiInput({
        midi: (event) => controls().midi(event),
        synth: deps.synth,
    });
    let sent: string | null = null;
    const send = (state: SongState) => {
        const json = JSON.stringify(state);
        if (json !== sent) {
            sent = json;
            midiInput.follow(state);
            deps.publish(state);
            contexts.stateChanged();
        }
    };
    const validator = (patchPath: string) =>
        candidateValidator((source, registry) =>
            deps.validate(patchPath, source, registry),
        );
    const player: SongPlayer = new SongPlayer({
        clock: new SongClock(() => readingOf(deps.synth.getTransportState())),
        compile: deps.compile,
        conductor: supervisor,
        execute: deps.execute,
        nodeText: (patchPath, name) =>
            nodeTextOf(deps.history, patchPath, name),
        playing: (patchPath) =>
            latestBufferRun(deps.ledger, sourceIdOf(patchPath), deps.returns),
        publish: (state) => {
            if (deps.session() === null) {
                send(state);
            }
        },
        readPatch: deps.readPatch,
        sourceIdOf,
        validate: (patchPath, source, base) =>
            validator(patchPath)(source, base),
    });
    listeners.add(player);
    const controls = (): SongControls => deps.session() ?? player;
    /** What of `patchPath` plays, or its file while none of it does. */
    const playingText = async (patchPath: string) =>
        latestBufferRun(deps.ledger, sourceIdOf(patchPath), deps.returns)
            ?.source ?? (await deps.readPatch(patchPath));
    const contexts: SongContexts = new SongContexts({
        forget: (songUri) => deps.lsp.forgetSongContext(songUri),
        history: deps.shownHistory,
        push: (context) => deps.lsp.updateSongContext(context),
        slots: async (patchPath) => [
            ...songSlotsOf(await playingText(patchPath)).keys(),
        ],
        state: () => controls().state(),
    });

    return {
        /**
         * Runs `request` with `run` as the song lets it play: a buffer run of
         * the song's patch plays the song's slots, and a run of another buffer
         * ends the song once it plays.
         */
        async execute(
            request: DslExecuteRequest,
            run: (request: DslExecuteRequest) => Promise<DSLExecuteResult>,
        ): Promise<DSLExecuteResult> {
            if (!request.song && request.filePath && request.sourceId) {
                sourceIds.set(request.filePath, request.sourceId);
            }
            const overlaid = player.overlay(request);
            const result = await run(overlaid.request);
            if (!result.success || request.song) {
                return result;
            }
            if (request.filePath) {
                contexts.changed(request.filePath);
            }
            const song = player.patchPath;
            if (song !== null && request.filePath !== song) {
                player.stopNow();
            } else {
                overlaid.landed();
            }
            return result;
        },

        /** The file or folder `from` moved to `to` in the app: a song of a patch in it follows. */
        pathMoved(from: string, to: string): void {
            for (const [file, sourceId] of [...sourceIds]) {
                const moved = movedFile(file, from, to);
                if (moved !== null) {
                    sourceIds.delete(file);
                    sourceIds.set(moved, sourceId);
                }
            }
            player.moved(from, to);
        },

        /** Stopping the transport ends the song at once. */
        transportStopped(): void {
            player.stopNow();
        },

        /**
         * Hosting or joining a session ends a song played alone; in a session
         * the window follows the host's song.
         */
        sessionChanged(snapshot: SessionSnapshot): void {
            if (snapshot.status !== 'disconnected') {
                player.stopNow();
            }
            send(controls().state());
        },

        /** The history of `patchPath` changed: the song checks its cues again. */
        historyChanged(patchPath: string): void {
            player.recheck(patchPath);
            contexts.changed(patchPath);
        },

        /** What a session host's song shares with the app's. */
        sessionBridge: {
            compile: deps.compile,
            conductor: supervisor,
            listen: (listener) => {
                listeners.add(listener);
                return () => listeners.delete(listener);
            },
        } satisfies SessionSongBridge,

        /** Commits a live control edit into the song's return point. */
        reviseControl(
            intent: SemanticControlIntent,
            options: LiveControlCommitOptions,
        ): void {
            player.returnPoint()?.revise(intent, options);
        },

        registerIpc(register: RegisterSongIPCHandler): void {
            registerSongIpc(register, controls);
            register('SONG_SHOW', async (patchPath, shown) => {
                contexts.show(
                    z.string().min(1).parse(patchPath),
                    z.boolean().parse(shown),
                );
            });
            register('SONG_PREVIEW', async (patchPath, ref, text) =>
                previewCue(
                    {
                        nodeText: (path, name) =>
                            nodeTextOf(deps.shownHistory(), path, name),
                        playing: playingText,
                        state: () => controls().state(),
                    },
                    z.string().min(1).parse(patchPath),
                    cueRefSchema.parse(ref),
                    z.string().parse(text),
                ),
            );
        },

        shutdown(): void {
            player.stopNow();
            supervisor.shutdown();
        },
    };
}
