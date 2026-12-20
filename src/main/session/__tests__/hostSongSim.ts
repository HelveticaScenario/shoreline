import type { ModuleSchema } from '@modular/core';
import { expect, vi } from 'vitest';
import * as Y from 'yjs';
import type { HistoryView } from '../../../shared/historyTypes';
import type { SongState } from '../../../shared/song/songTypes';
import type { SongToMainMessage } from '../../../song/protocol';
import { Conductor } from '../../../song/conductor';
import type { HistoryReader } from '../../history/historyAccess';
import { compileSong, settle } from '../../song/__tests__/songPlayerHarness';
import type { ClockTimers } from '../../song/songClock';
import type { SongPlayer } from '../../song/songPlayer';
import { HostSong } from '../hostSong';
import { WorkspaceDocStore } from '../workspaceDoc';
import { createSessionSim } from './sessionSim';

export const START_MS = 1_000_000;
/** Bar 0 at 120 BPM in 4/4, the start lead after the first run. */
const ORIGIN_MS = START_MS + 220;
const BAR_MS = 2_000;
export const atBarMs = (bar: number) => ORIGIN_MS + bar * BAR_MS;

export const FILE = 'song.sl';
/** The song script of `FILE`. */
export const SONG_SCRIPT = 'song.song.ts';

/** A history whose nodes are `scenes`, each tagged with its own name. */
function historyOf(scenes: Readonly<Record<string, string>>): HistoryReader {
    const rows = Object.keys(scenes).map((name, index) => ({
        id: `node-${index}`,
        scenes: [name],
    }));
    return {
        source: async (_path, id) => {
            const row = rows.find((r) => r.id === id);
            return row ? scenes[row.scenes[0]] : null;
        },
        view: async () => ({ rows }) as unknown as HistoryView,
    };
}

/**
 * A session host with its song: the real runner, claims and playback of
 * `createSessionSim`, the song's conductor in process, and a session clock
 * the test moves by setting the time. The host has played its buffer since
 * bar 0 once `start` resolves.
 */
export function hostSongSim(options: {
    initialSource: string;
    guestPeerIds: readonly string[];
    scenes: Readonly<Record<string, string>>;
    schemas: readonly ModuleSchema[];
    /** Workspace files the shared docs do not hold, by path. */
    files?: Readonly<Record<string, string>>;
    /** How long Play waits for a peer's edits to the song script. */
    editsWaitMs?: number;
}) {
    const files = options.files ?? {};
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(START_MS);
    const sim = createSessionSim({
        guestPeerIds: options.guestPeerIds,
        hostPeerId: 'host',
        initialSource: options.initialSource,
        schemas: options.schemas,
    });
    let listener: Pick<SongPlayer, 'handle' | 'lost'> | null = null;
    /** Every message the conductor sent, in order. */
    const messages: SongToMainMessage[] = [];
    const conductor = new Conductor((msg) => {
        messages.push(msg);
        if (msg.type !== 'pong') {
            queueMicrotask(() => listener?.handle(msg));
        }
    }, 200);
    let timer: (() => void) | null = null;
    const timers: ClockTimers = {
        clearTimeout: (handle) => {
            if (timer === handle) {
                timer = null;
            }
        },
        setTimeout: (run) => (timer = run),
    };
    const states: SongState[] = [];
    const song = new HostSong(
        {
            bridge: { history: historyOf(options.scenes) },
            docs: sim.host.docs,
            editsWaitMs: options.editsWaitMs,
            files: {
                loadFile: async (path) => {
                    const content = files[path];
                    if (content === undefined) {
                        throw new Error(`No file ${path}`);
                    }
                    return {
                        content,
                        savedContent: content,
                        state: new Uint8Array(),
                    };
                },
            },
            playback: sim.host.playback,
            publish: (state) => states.push(state),
            runner: sim.host.runner,
            slotClaims: sim.host.slotClaims,
        },
        {
            compile: compileSong,
            conductor: {
                post: (msg) => conductor.handle(msg),
                unavailable: () => null,
            },
            listen: (next) => {
                listener = next;
                return () => {
                    listener = null;
                };
            },
        },
        timers,
    );

    return {
        sim,
        song,
        states,
        messages,
        /** Plays the buffer from bar 0, as the host does before the song. */
        async start(): Promise<void> {
            await sim.run('host');
            await settle();
        },
        /** Moves the session to `bar` and wakes the song. */
        async at(bar: number): Promise<void> {
            vi.setSystemTime(atBarMs(bar));
            await settle();
            const run = timer;
            timer = null;
            run?.();
            await settle();
        },
        dispose(): void {
            song.dispose();
            sim.dispose();
            vi.useRealTimers();
        },
    };
}

export type HostSongSim = ReturnType<typeof hostSongSim>;

/**
 * A guest of the host in `s` with the song script open, holding `script`:
 * its edits go to the host only when the test delivers them.
 */
export function guestWithScript(s: HostSongSim, script: string) {
    const host = s.sim.host.docs;
    host.ensureDoc(SONG_SCRIPT, script);
    const outbox: Uint8Array[] = [];
    const docs = new WorkspaceDocStore({
        onNetworkUpdate: (_path, update) => outbox.push(update),
        onRendererUpdate: () => {},
    });
    docs.applyRemoteUpdate(SONG_SCRIPT, host.encodeState(SONG_SCRIPT)!, true);
    const pane = new Y.Doc();
    Y.applyUpdate(pane, docs.encodeState(SONG_SCRIPT)!);
    pane.on('update', (update: Uint8Array) =>
        docs.applyLocalRendererUpdate(SONG_SCRIPT, update),
    );
    return {
        docs,
        /** The song script as the guest's pane holds it. */
        text: () => pane.getText('content').toJSON(),
        /** Replaces `search` with `text` in the guest's pane. */
        edit(search: string, text: string) {
            const content = pane.getText('content');
            const at = content.toJSON().indexOf(search);
            expect(at).toBeGreaterThanOrEqual(0);
            pane.transact(() => {
                content.delete(at, search.length);
                content.insert(at, text);
            });
        },
        /** Hands the host every edit on its way. */
        deliver() {
            for (const update of outbox.splice(0)) {
                host.applyRemoteUpdate(SONG_SCRIPT, update, false, 'ana');
            }
        },
        dispose() {
            pane.destroy();
            docs.dispose();
        },
    };
}
