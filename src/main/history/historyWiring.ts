import type { ModuleSchema } from '@modular/core';
import type {
    SemanticControlIntent,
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
import { HistoryStore } from './historyStore';
import { hostHistoryHooks } from './sessionHistory';

export interface HistoryWiringDeps {
    playedRuns: HistoryRecorderDeps['playedRuns'];
    transport: HistoryRecorderDeps['transport'];
    schemas: () => readonly ModuleSchema[] | undefined;
    session: () => Pick<
        SessionManager,
        'getSnapshot' | 'notifyHistoryChanged' | 'sendHostRpc'
    >;
    /** Tells the window the history of the patch file at `filePath` gained records. */
    notifyWindow: (filePath: string) => void;
    /** `filePath` in the session workspace, or null outside it. */
    sessionRelPath: (filePath: string) => string | null;
    /** The file at `relPath` in the session workspace, or null when there is none. */
    sessionFilePath: (relPath: string) => string | null;
}

const isGuest = (snapshot: SessionSnapshot): boolean =>
    snapshot.role === 'guest' && snapshot.status === 'connected';

/**
 * The app's patch histories: the recorder, the workspace's store it records
 * into, and how a session shares them. A guest records nothing from the moment
 * it joins the session, as the host records every peer's runs, control edits
 * and saves; it reads the host's histories instead, and hears when they
 * change.
 */
export function createHistoryWiring(deps: HistoryWiringDeps) {
    const snapshot = () => deps.session().getSnapshot();
    const recorder = new HistoryRecorder({
        playedRuns: deps.playedRuns,
        resolveParamName: cachedFacetParamResolver(deps.schemas),
        transport: deps.transport,
    });
    const local = localHistory(recorder);
    const guestReader = guestHistoryClient(
        (method, params) => deps.session().sendHostRpc(method, params),
        deps.sessionRelPath,
    );
    let store: HistoryStore | null = null;
    let paused = false;
    const changed = (filePath: string) => {
        deps.notifyWindow(filePath);
        if (snapshot().role === 'host') {
            const rel = deps.sessionRelPath(filePath);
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
            onFileSaved: hooks.onFileSaved,
            onPathRenamed: hooks.onPathRenamed,
            onHistoryChanged: (relPath: string) => {
                const filePath = deps.sessionFilePath(relPath);
                if (filePath !== null) {
                    deps.notifyWindow(filePath);
                }
            },
        },

        /** Records into the histories of the workspace folder `root`, or none. */
        setWorkspaceRoot(root: string | null): void {
            store = root
                ? new HistoryStore(root, { onChanged: changed })
                : null;
            recorder.setStore(paused ? null : store);
        },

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
            const untitled = /^file:\/\/\/(untitled-\d+)\.mts$/.exec(uri);
            if (untitled) {
                recorder.noteUntitledClosed(untitled[1]);
            }
        },

        /** Applies a live control edit the window committed. */
        commitLiveControl: <T>(
            intent: SemanticControlIntent,
            apply: () => T,
        ): T => recorder.controlEdit(controlKeyOf(intent), apply),

        registerIpc(register: RegisterIPCHandler): void {
            registerHistoryIpc(register, local, () =>
                paused ? guestReader : null,
            );
        },

        flush: () => recorder.flush(),
    };
}
