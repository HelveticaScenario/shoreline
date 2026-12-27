import fs from 'node:fs';
import type { ModuleSchema } from '@modular/core';
import { controlApplyEventToIntent } from '../../shared/playingControls';
import {
    fromUntitledSessionPath,
    toUntitledSessionPath,
} from '../../shared/sessionPaths';
import type {
    SemanticControlIntent,
    SessionControlApplyEvent,
    SessionSnapshot,
} from '../../shared/sessionTypes';
import { z } from 'zod';
import type { SessionManager } from '../session/sessionManager';
import { cachedFacetParamResolver } from '../session/facetParamResolver';
import { guestHistoryClient } from '../session/guestHistoryClient';
import { localHistory } from './historyAccess';
import { controlKeyOf } from './historyControls';
import { registerHistoryIpc, type RegisterIPCHandler } from './historyIpc';
import { HistoryRecorder } from './historyRecorder';
import type { HistoryRecorderDeps } from './historyRecorderTypes';
import { HistoryStore } from './historyStore';
import {
    PatchHistories,
    untitledIdAt,
    type OpenedBuffer,
} from './patchHistories';
import type { SubmittedRunOrigin } from './runOrigins';
import { hostHistoryHooks, peerNameIn } from './sessionHistory';

export interface HistoryWiringDeps {
    playedRuns: HistoryRecorderDeps['playedRuns'];
    transport: HistoryRecorderDeps['transport'];
    schemas: () => readonly ModuleSchema[] | undefined;
    /** The app's own folder for the histories of untitled buffers. */
    untitledDir: string;
    session: () => Pick<
        SessionManager,
        'getSnapshot' | 'notifyHistoryChanged' | 'sendHostRpc'
    >;
    /** Tells the window the history of the patch at `filePath` changed. */
    notifyWindow: (filePath: string) => void;
    /** Writes what the window stores, its unsaved buffers too, to disk now. */
    flushWindowStorage: () => void;
    /** `filePath` in the session workspace, or null outside it. */
    sessionRelPath: (filePath: string) => string | null;
    /** The file at `relPath` in the session workspace, or null when there is none. */
    sessionFilePath: (relPath: string) => string | null;
}

/**
 * How long after a session peer's control edit arrives the window's commit of
 * it is credited to them.
 */
const REMOTE_CONTROL_MS = 2_000;

const reopenedBuffersSchema = z.array(
    z.object({ patch: z.string(), text: z.string() }),
);

/** The untitled buffers a session gives its host's window back once that opens. */
const sharedUntitled = ({
    openEditors = [],
    role,
}: SessionSnapshot): OpenedBuffer[] =>
    openEditors.flatMap((rel) => {
        const patch = role === 'host' ? fromUntitledSessionPath(rel) : null;
        return patch === null ? [] : [{ patch }];
    });

const isGuest = (snapshot: SessionSnapshot): boolean =>
    snapshot.role === 'guest' && snapshot.status === 'connected';

/**
 * The app's patch histories: the recorder, the workspace's store it records
 * into, and how a session shares them. A guest records nothing from the moment
 * it joins the session, as the host records every peer's runs, control edits
 * and stars; it reads and marks the host's histories instead, and hears when they
 * change.
 */
export function createHistoryWiring(deps: HistoryWiringDeps) {
    const snapshot = () => deps.session().getSnapshot();
    const selfName = () => peerNameIn(snapshot(), snapshot().selfId);
    /** The path guests know the patch at `filePath` by. */
    const relPathOf = (filePath: string) =>
        toUntitledSessionPath(filePath) ?? deps.sessionRelPath(filePath);
    const recorder = new HistoryRecorder({
        peerName: (peerId) => peerNameIn(snapshot(), peerId),
        playedRuns: deps.playedRuns,
        resolveParamName: cachedFacetParamResolver(deps.schemas),
        transport: deps.transport,
    });
    const local = localHistory(recorder);
    const guestMarker = guestHistoryClient(
        (...request) => deps.session().sendHostRpc(...request),
        relPathOf,
    );
    let paused = false;
    /** The peer whose edit of each control, by control key, the host relayed last. */
    const remoteControls = new Map<string, { senderId: string; at: number }>();
    const changed = (filePath: string) => {
        deps.notifyWindow(filePath);
        if (snapshot().role === 'host') {
            const rel = relPathOf(filePath);
            if (rel !== null) {
                deps.session().notifyHistoryChanged(rel);
            }
        }
    };

    try {
        fs.mkdirSync(deps.untitledDir, { recursive: true });
    } catch (error) {
        console.warn('Untitled histories cannot be kept:', error);
    }
    const untitled = new HistoryStore(deps.untitledDir, {
        onChanged: (filePath) => {
            // After a crash the buffer must be back for its history to be.
            deps.flushWindowStorage();
            changed(untitledIdAt(filePath));
        },
    });
    const historiesIn = (root: string | null) =>
        new PatchHistories(
            untitled,
            root === null
                ? null
                : new HistoryStore(root, { onChanged: changed }),
        );
    let histories = historiesIn(null);
    recorder.setStore(histories);

    const hooks = hostHistoryHooks(recorder, local, snapshot);

    return {
        recorder,
        /** The session bridge's history hooks. */
        bridge: {
            history: hooks.history,
            onPathRenamed: hooks.onPathRenamed,
            onRunStarting: hooks.onRunStarting,
            onHistoryChanged: (relPath: string) => {
                const filePath = deps.sessionFilePath(relPath);
                if (filePath !== null) {
                    deps.notifyWindow(filePath);
                }
            },
            /** Notes who made a control edit the host relays to its window. */
            onControlApply: (
                event: SessionControlApplyEvent,
                senderId?: string,
            ) => {
                const intent = controlApplyEventToIntent(event);
                const key = intent && controlKeyOf(intent);
                if (key && senderId !== undefined) {
                    remoteControls.set(key, { at: Date.now(), senderId });
                }
            },
        },

        /** Records files into the histories of the workspace folder `root`, or none. */
        setWorkspaceRoot(root: string | null): void {
            histories = historiesIn(root);
            recorder.setStore(paused ? null : histories);
        },

        /**
         * The history id the header of the patch file at `absPath` is saved
         * with; a `fresh` file is first saved from an untitled buffer.
         */
        headerId: (absPath: string, fresh: boolean): string | null =>
            histories.headerId(absPath, fresh),

        /** Follows the session: a guest records nothing. */
        sessionChanged(next: SessionSnapshot): void {
            if (isGuest(next) !== paused) {
                paused = !paused;
                recorder.setStore(paused ? null : histories);
            }
        },

        /** Notes where run `updateId` came from, unless a guest ran it here. */
        noteSubmitted(updateId: number, origin: SubmittedRunOrigin): void {
            if (!isGuest(snapshot())) {
                recorder.noteSubmitted(updateId, origin);
            }
        },

        /** Applies a live control edit the window committed, crediting whoever made it. */
        commitLiveControl<T>(intent: SemanticControlIntent, apply: () => T): T {
            const key = controlKeyOf(intent);
            const remote = key === null ? undefined : remoteControls.get(key);
            if (key !== null) {
                remoteControls.delete(key);
            }
            const by =
                remote && Date.now() - remote.at <= REMOTE_CONTROL_MS
                    ? peerNameIn(snapshot(), remote.senderId)
                    : selfName();
            return recorder.controlEdit({ by, key }, apply);
        },

        registerIpc(register: RegisterIPCHandler): void {
            registerHistoryIpc(
                register,
                local,
                () => (paused ? guestMarker : null),
                selfName,
            );
            register('HISTORY_UNTITLED_CLOSED', (id) => {
                if (!paused) {
                    recorder.noteUntitledClosed(z.string().parse(id));
                }
            });
            register('HISTORY_BUFFERS_REOPENED', (reopened) => {
                recorder.noteReopened(histories, [
                    ...reopenedBuffersSchema.parse(reopened),
                    ...sharedUntitled(snapshot()),
                ]);
            });
        },

        flush: () => recorder.flush(),
    };
}
