import type { QueuedTrigger } from '@modular/core';
import type { DSLExecuteResult } from '../../shared/ipcTypes';
import type {
    SemanticControlIntent,
    SessionClockState,
} from '../../shared/sessionTypes';
import type { SongMidiEvent } from '../../shared/song/songMidi';
import type { SongStartRefusal } from '../../shared/song/songTypes';
import { songSlotsOf } from '../../shared/song/songSlots';
import { SONG_PEER_ID, type SongState } from '../../shared/song/songTypes';
import {
    SongClock,
    type ClockReading,
    type ClockTimers,
} from '../song/songClock';
import type { SongRunRequest } from '../song/songActive';
import { SongPlayer } from '../song/songPlayer';
import { runOfSource } from '../song/songReturn';
import { candidateValidator } from '../song/songValidation';
import { nodeTextOf, type SessionSongBridge } from '../song/songWiring';
import { barAtHostMs, barsPerMsOf } from './clockSync';
import type { LiveControlCommitOptions } from './hostCommittedControl';
import type { HostPlaybackController } from './hostPlayback';
import type { HostPlaybackRunner } from './hostPlaybackRunner';
import type { HostFileStore } from './hostFileStore';
import { PLAY_START_LEAD_MS } from './hostRunClock';
import type { HostSlotClaims } from './hostSlotClaims';
import { matchesOrUnder } from './sessionPathMaps';
import type { SessionHostBridge } from './sessionTypesInternal';
import type { WorkspaceDocStore } from './workspaceDoc';

export interface HostSongDeps {
    bridge: Pick<SessionHostBridge, 'history' | 'validatePlaybackCandidate'>;
    docs: Pick<WorkspaceDocStore, 'getContent' | 'whenHolds'>;
    files: Pick<HostFileStore, 'loadFile'>;
    playback: Pick<
        HostPlaybackController,
        'getClock' | 'isPlayingBuffer' | 'returnSource'
    >;
    runner: Pick<HostPlaybackRunner, 'run'>;
    slotClaims: Pick<
        HostSlotClaims,
        'claimSlot' | 'getClaimsSnapshot' | 'onRunCommitted' | 'releaseSlot'
    >;
    /** Shares the song's state with every peer. */
    publish: (state: SongState) => void;
    /** How long Play waits for a peer's edits to its script; `EDITS_WAIT_MS` by default. */
    editsWaitMs?: number;
}

/** How long Play waits for the asking peer's edits to the song script to arrive. */
export const EDITS_WAIT_MS = 5_000;

/**
 * The song of a hosted session, when the app plays songs; `share` sends its
 * state to every peer.
 */
export function hostSongFor(
    bridge: SessionHostBridge,
    parts: Omit<HostSongDeps, 'bridge' | 'publish'>,
    share: (state: SongState) => void,
): HostSong | null {
    return bridge.song
        ? new HostSong({ ...parts, bridge, publish: share }, bridge.song)
        : null;
}

/**
 * Where the session's transport is, as the song counts it: the session bar,
 * which every peer's `atBar` counts. It plays from the bar its run starts it
 * on, once the start lead has passed.
 */
export function sessionReading(
    clock: SessionClockState,
    now: number,
): ClockReading {
    const playing = clock.playing && now >= clock.originHostMs;
    return {
        bar: playing ? barAtHostMs(clock, now) : clock.originBar,
        barsPerMs: barsPerMsOf(clock.tempo, clock.numerator, clock.denominator),
        beatsPerBar: Math.max(1, clock.numerator),
        playing,
    };
}

/** The slot ids of the slots named `names` in any of `texts`. */
function slotIdsOf(
    names: Iterable<string>,
    texts: readonly (string | null)[],
): string[] {
    const wanted = new Set(names);
    const ids = new Set<string>();
    for (const text of texts) {
        for (const [name, slot] of text === null ? [] : songSlotsOf(text)) {
            if (wanted.has(name)) {
                ids.add(slot.id);
            }
        }
    }
    return [...ids];
}

/** The song names of slot ids `ids`, as `texts` name them. */
function slotNamesOf(
    ids: readonly string[],
    texts: readonly (string | null)[],
): string[] {
    const byId = new Map<string, string>();
    for (const text of texts) {
        for (const [name, slot] of text === null ? [] : songSlotsOf(text)) {
            byId.set(slot.id, name);
        }
    }
    return ids.flatMap((id) => {
        const name = byId.get(id);
        return name === undefined ? [] : [name];
    });
}

/**
 * The session's song, which the host runs for every peer. It plays as a
 * virtual peer, `SONG_PEER_ID`: each cue is a run of the patch that changes
 * only the song's attached slots, which every peer lands at the same bar,
 * and the song holds a claim on each attached slot, so other peers' runs
 * leave them alone. A run of another peer that changes an attached slot
 * detaches it.
 */
export class HostSong {
    private readonly player: SongPlayer;
    private readonly unlisten: () => void;
    /** The patch whose slots the song holds claims in. */
    private claimedPath: string | null = null;

    constructor(
        private readonly deps: HostSongDeps,
        song: SessionSongBridge,
        timers?: ClockTimers,
    ) {
        const { bridge, playback } = deps;
        const validate = bridge.validatePlaybackCandidate;
        this.player = new SongPlayer({
            clock: new SongClock(
                () => sessionReading(playback.getClock(), Date.now()),
                timers,
            ),
            compile: song.compile,
            conductor: song.conductor,
            execute: (request, slots) => this.runCue(request, slots),
            leadMs: PLAY_START_LEAD_MS,
            nodeText: async (path, name) =>
                bridge.history ? nodeTextOf(bridge.history, path, name) : null,
            playing: (path) => {
                const source = playback.isPlayingBuffer(path)
                    ? playback.returnSource(path)
                    : null;
                return source === null ? null : runOfSource(source);
            },
            publish: (state) => {
                this.syncClaims(state);
                deps.publish(state);
            },
            readPatch: (path) => this.readText(path),
            sourceIdOf: (path) => path,
            ...(validate
                ? {
                      validate: (path, source, base) =>
                          candidateValidator((text, registry) =>
                              validate(path, text, registry),
                          )(source, base),
                  }
                : {}),
        });
        this.unlisten = song.listen(this.player);
        deps.slotClaims.onRunCommitted((path, changed) =>
            this.runCommitted(path, changed),
        );
    }

    state(): SongState {
        return this.player.state();
    }

    /** The text of the file at `path` as the session's shared doc holds it. */
    async readText(path: string): Promise<string> {
        const { docs, files } = this.deps;
        return docs.getContent(path) ?? (await files.loadFile(path)).content;
    }

    /**
     * Whether the shared doc of `path` holds every edit state vector `seen`
     * names, waiting up to `editsWaitMs` for those still on their way.
     */
    holds(path: string, seen: string): Promise<boolean> {
        const { docs, editsWaitMs } = this.deps;
        return docs.whenHolds(path, seen, editsWaitMs ?? EDITS_WAIT_MS);
    }

    /** Plays `text` over patch `path`, or reloads it while it plays. */
    start(path: string, text: string): Promise<SongStartRefusal | null> {
        return this.player.start(path, text);
    }

    stop(path: string, trigger: QueuedTrigger): Promise<void> {
        return this.player.stop(path, trigger);
    }

    /** Hold, Resume, Step and Run from Cursor of the song, as the player does them. */
    get stepping(): Pick<SongPlayer, 'hold' | 'resume' | 'step' | 'seek'> {
        return this.player;
    }

    /**
     * Hands a MIDI event, the host's or a guest's, to the song at the
     * session bar it carries; the song drops one none of its bindings
     * match.
     */
    midi(event: SongMidiEvent): void {
        this.player.midi(event);
    }

    /** Gives slot `name` back to the song, taking its claim from whoever holds it. */
    async reattach(path: string, name: string): Promise<void> {
        const state = this.player.state();
        if (state.patchPath !== path || !state.detached.includes(name)) {
            return;
        }
        for (const id of slotIdsOf([name], this.textsOf(path))) {
            this.deps.slotClaims.claimSlot(
                path,
                id,
                'explicit',
                true,
                SONG_PEER_ID,
            );
        }
        await this.player.reattach(path, name);
    }

    /** The history of `path` changed: the song checks its cues again. */
    historyChanged(path: string): void {
        this.player.recheck(path);
    }

    /** The transport stopped, or the song's patch went: the song ends at once. */
    transportStopped(): void {
        this.player.stopNow();
    }

    /** Ends the song when `path`, removed, holds its patch. */
    pathGone(path: string): void {
        const playing = this.player.patchPath;
        if (playing !== null && matchesOrUnder(playing, path)) {
            this.player.stopNow();
        }
    }

    /**
     * The file or folder `from` was renamed to `to`, its claims and playback
     * already following it: a song of a patch in it follows too.
     */
    pathMoved(from: string, to: string): void {
        this.player.moved(from, to);
    }

    /** Commits a live control edit into the song's return point. */
    reviseControl(
        intent: SemanticControlIntent,
        options: LiveControlCommitOptions,
    ): void {
        this.player.returnPoint()?.revise(intent, options);
    }

    dispose(): void {
        this.player.stopNow();
        this.unlisten();
    }

    /** Runs a cue, or the hand back, as a run of the song's peer. */
    private async runCue(
        request: SongRunRequest,
        slots: ReadonlySet<string>,
    ): Promise<DSLExecuteResult> {
        const { atBar, filePath, song, source, trigger } = request;
        const slotIds = slotIdsOf(slots, [source, ...this.textsOf(filePath)]);
        try {
            const result = await this.deps.runner.run(
                filePath,
                trigger,
                undefined,
                SONG_PEER_ID,
                { atBar, kind: 'cue', mark: song, slotIds, source },
            );
            if (result.kind === 'cancelled') {
                return { cancelled: true, success: false };
            }
            this.syncClaims(this.player.state());
            return { success: true };
        } catch (error) {
            return {
                errorMessage:
                    error instanceof Error ? error.message : String(error),
                success: false,
            };
        }
    }

    /** What plays of `path` and its buffer's text, which name its slots. */
    private textsOf(path: string): (string | null)[] {
        return [
            this.deps.playback.returnSource(path),
            this.deps.docs.getContent(path),
        ];
    }

    /**
     * A run of another peer settled: one of another patch ends the song; one
     * of the song's patch detaches the attached slots it changed.
     */
    private runCommitted(path: string, changed: string[]): void {
        const playing = this.player.patchPath;
        if (playing === null) {
            return;
        }
        if (playing !== path) {
            this.player.stopNow();
            return;
        }
        this.player.detach(path, slotNamesOf(changed, this.textsOf(path)));
        this.syncClaims(this.player.state());
    }

    /**
     * Holds a claim on each attached slot and on no other. A slot another
     * peer holds a claim in stays theirs: last editor owns.
     */
    private syncClaims(state: SongState): void {
        const { slotClaims } = this.deps;
        const path = state.patchPath;
        if (this.claimedPath !== null && this.claimedPath !== path) {
            this.releaseAll(this.claimedPath, new Set());
        }
        this.claimedPath = path;
        if (path === null) {
            return;
        }
        const detached = new Set(state.detached);
        const wanted = new Set(
            slotIdsOf(
                state.owned.filter((name) => !detached.has(name)),
                this.textsOf(path),
            ),
        );
        const held = this.releaseAll(path, wanted);
        for (const id of wanted) {
            if (!held.has(id)) {
                slotClaims.claimSlot(path, id, 'explicit', false, SONG_PEER_ID);
            }
        }
    }

    /** Releases the song's claims in `path` but `keep`; returns those it keeps. */
    private releaseAll(path: string, keep: ReadonlySet<string>): Set<string> {
        const { slotClaims } = this.deps;
        const held = new Set<string>();
        const claims = slotClaims.getClaimsSnapshot()[path] ?? {};
        for (const { peerId, slotId } of Object.values(claims)) {
            if (peerId !== SONG_PEER_ID) {
                continue;
            }
            if (keep.has(slotId)) {
                held.add(slotId);
            } else {
                slotClaims.releaseSlot(path, slotId, SONG_PEER_ID);
            }
        }
        return held;
    }
}
