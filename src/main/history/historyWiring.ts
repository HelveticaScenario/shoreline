import type { ModuleSchema } from '@modular/core';
import { controlApplyEventToIntent } from '../../shared/liveControlSlotSync';
import { toUntitledSessionPath } from '../../shared/sessionPaths';
import type {
    SemanticControlIntent,
    SessionControlApplyEvent,
    SessionSnapshot,
} from '../../shared/sessionTypes';
import type { SessionManager } from '../session/sessionManager';
import { cachedFacetParamResolver } from '../session/facetParamResolver';
import { guestHistoryClient } from '../session/guestHistoryClient';
import { localHistory } from './historyAccess';
import { controlKeyOf } from './historyControls';
import { registerHistoryIpc, type RegisterIPCHandler } from './historyIpc';
import { HistoryRecorder } from './historyRecorder';
import type {
    HistoryRecorderDeps,
    SubmittedRunOrigin,
} from './historyRecorderTypes';
import { HistoryStore, type UntitledHistories } from './historyStore';
import { hostHistoryHooks, peerNameIn } from './sessionHistory';

export interface HistoryWiringDeps {
    playedRuns: HistoryRecorderDeps['playedRuns'];
    transport: HistoryRecorderDeps['transport'];
    schemas: () => readonly ModuleSchema[] | undefined;
    session: () => Pick<
        SessionManager,
        'getSnapshot' | 'notifyHistoryChanged' | 'sendHostRpc'
    >;
    /** Tells the window the history of the patch at `filePath` changed. */
    notifyWindow: (filePath: string) => void;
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
    const untitled: UntitledHistories = new Map();
    /** The path guests know the patch at `filePath` by. */
    const relPathOf = (filePath: string) =>
        toUntitledSessionPath(filePath) ?? deps.sessionRelPath(filePath);
    const recorder = new HistoryRecorder({
        peerName: (peerId) => peerNameIn(snapshot(), peerId),
        playedRuns: deps.playedRuns,
        resolveParamName: cachedFacetParamResolver(deps.schemas),
        transport: deps.transport,
        untitled,
    });
    const local = localHistory(recorder);
    const guestMarker = guestHistoryClient(
        (method, params) => deps.session().sendHostRpc(method, params),
        relPathOf,
    );
    let store: HistoryStore | null = null;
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

        /** Records into the histories of the workspace folder `root`, or none. */
        setWorkspaceRoot(root: string | null): void {
            store = root
                ? new HistoryStore(root, { onChanged: changed, untitled })
                : null;
            recorder.setStore(paused ? null : store);
        },

        /**
         * The history id the header of the patch file at `absPath` is saved
         * with; a `fresh` file is first saved from an untitled buffer.
         */
        headerId: (absPath: string, fresh: boolean): string | null =>
            store?.headerId(absPath, fresh) ?? null,

        /** Follows the session: a guest records nothing. */
        sessionChanged(next: SessionSnapshot): void {
            if (isGuest(next) !== paused) {
                paused = !paused;
                recorder.setStore(paused ? null : store);
            }
        },

        /** Notes where run `updateId` came from, unless a guest ran it here. */
        noteSubmitted(updateId: number, origin: SubmittedRunOrigin): void {
            if (!isGuest(snapshot())) {
                recorder.noteSubmitted(updateId, origin);
            }
        },

        /** Notes that the editor model at `uri` closed. */
        noteModelClosed(uri: string): void {
            const match = /^file:\/\/\/(untitled-\d+)\.mts$/.exec(uri);
            if (match) {
                recorder.noteUntitledClosed(match[1]);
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
        },

        flush: () => recorder.flush(),
    };
}
